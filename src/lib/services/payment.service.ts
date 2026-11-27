import { prisma } from "@/lib/utils/db";
import { getOrCreateWallet, creditWalletTx } from "@/lib/wallet/wallet.service";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/utils/errors";
import { realtimeBus } from "@/lib/realtime/bus";
import { sendAdminAlert } from "@/lib/services/notification.service";
import {
  classifyDepositAmount,
  describeDepositMismatch,
  describeDepositRange,
  isDepositAmountInRange,
} from "@/lib/utils/deposit-amount";
import logger from "@/lib/utils/logger";
import { d } from "@/lib/utils/money";
import crypto from "crypto";

/** Deterministic per deposit, so a replay can never credit the same NAP twice. */
export function depositIdempotencyKey(paymentTransactionId: string): string {
  return `deposit-${paymentTransactionId}`;
}

export interface DepositIntentResult {
  transactionId: string;
  paymentCode: string;
  amount: string;
  qrUrl: string;
  bankInfo: {
    bankBin: string;
    accountNumber: string;
    accountName: string;
  };
  expiresAt: Date;
}

function generatePaymentCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "NAP";
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(crypto.randomInt(chars.length));
  }
  return code;
}

export async function createDepositIntent(
  userId: string,
  amount: number,
): Promise<DepositIntentResult> {
  if (!isDepositAmountInRange(amount)) {
    throw new ValidationError(
      `Số tiền nạp phải trong khoảng ${describeDepositRange()}`,
    );
  }

  // Đóng các ý định nạp đã quá hạn. Trạng thái EXPIRED (không phải CANCELLED):
  // không ai hủy, khách chỉ không chuyển khoản trong thời hạn.
  await prisma.paymentTransaction.updateMany({
    where: {
      userId,
      status: "PENDING",
      expiresAt: { lt: new Date() },
    },
    data: {
      status: "EXPIRED",
      failureReason: "Quá thời hạn 5 phút (Tự động hủy)",
    },
  });

  const wallet = await getOrCreateWallet(userId);

  // Generate unique payment code
  let paymentCode = generatePaymentCode();
  let exists = await prisma.paymentTransaction.findUnique({
    where: { paymentCode },
  });
  while (exists) {
    paymentCode = generatePaymentCode();
    exists = await prisma.paymentTransaction.findUnique({
      where: { paymentCode },
    });
  }

  const bankBin = process.env.VIETQR_BANK_BIN || "970422";
  const accountNumber = process.env.VIETQR_BANK_ACCOUNT_NUMBER || "0000000000";
  const accountName =
    process.env.VIETQR_BANK_ACCOUNT_NAME || "MARKETPLACE ADMIN";

  // Thời hạn nạp tiền: đúng 5 phút
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  const txn = await prisma.paymentTransaction.create({
    data: {
      userId,
      walletId: wallet.id,
      paymentCode,
      amount: d(amount).toFixed(2),
      status: "PENDING",
      paymentMethod: "VIETQR",
      gateway: "SEPAY",
      expiresAt,
    },
  });

  const qrUrl = `https://img.vietqr.io/image/${bankBin}-${accountNumber}-compact2.png?amount=${amount}&addInfo=${paymentCode}&accountName=${encodeURIComponent(
    accountName,
  )}`;

  return {
    transactionId: txn.id,
    paymentCode,
    amount: d(amount).toFixed(2),
    qrUrl,
    bankInfo: {
      bankBin,
      accountNumber,
      accountName,
    },
    expiresAt,
  };
}

export async function processPaymentWebhook(
  payload: Record<string, any>,
  signature?: string,
) {
  const webhookId = String(
    payload.id || payload.transactionId || crypto.randomUUID(),
  );
  const gatewayName = "SEPAY";

  // Check if webhook already processed
  const existingWebhook = await prisma.paymentWebhook.findUnique({
    where: {
      gatewayName_webhookId: {
        gatewayName,
        webhookId,
      },
    },
  });

  if (existingWebhook?.processed) {
    return { alreadyProcessed: true };
  }

  await prisma.paymentWebhook.upsert({
    where: {
      gatewayName_webhookId: {
        gatewayName,
        webhookId,
      },
    },
    create: {
      gatewayName,
      webhookId,
      payload: JSON.stringify(payload),
      signature: signature ?? null,
      status: "PENDING",
    },
    update: {
      payload: JSON.stringify(payload),
    },
  });

  // 1. Ignore if transaction is money out (transferType !== "in")
  if (payload.transferType && payload.transferType !== "in") {
    logger.info(
      { transferType: payload.transferType },
      "SePay webhook skipped: transaction is not incoming transfer",
    );
    return {
      success: false,
      reason: "Giao dịch không phải tiền vào (transferType !== 'in')",
    };
  }

  // 2. Extract transfer amount
  const transferAmount = Number(payload.transferAmount || payload.amount || 0);
  if (transferAmount <= 0) {
    logger.warn(
      { payload },
      "SePay webhook received with non-positive transferAmount",
    );
    return { success: false, reason: "Số tiền chuyển khoản không hợp lệ" };
  }

  // 3. Search for NAPXXXXXX code: check direct code from SePay first, then parse content / description
  const directCode =
    typeof payload.code === "string" ? payload.code.trim().toUpperCase() : "";
  let paymentCode = directCode.match(/^NAP[A-Z0-9]{6}$/i) ? directCode : "";

  if (!paymentCode) {
    const content = String(payload.content || payload.description || "");
    const codeMatch = content.match(/NAP[A-Z0-9]{6}/i);
    if (codeMatch) {
      paymentCode = codeMatch[0].toUpperCase();
    }
  }

  if (!paymentCode) {
    const content = String(payload.content || payload.description || "");
    logger.warn(
      { content },
      "Payment webhook received without matching NAP code",
    );
    await prisma.paymentWebhook.update({
      where: { gatewayName_webhookId: { gatewayName, webhookId } },
      data: {
        status: "IGNORED",
        error: "Không tìm thấy mã nạp tiền NAP trong nội dung chuyển khoản",
      },
    });
    return { success: false, reason: "No payment code found" };
  }

  const paymentTxn = await prisma.paymentTransaction.findUnique({
    where: { paymentCode },
  });

  if (!paymentTxn) {
    logger.warn({ paymentCode }, "Payment transaction not found for code");
    await prisma.paymentWebhook.update({
      where: { gatewayName_webhookId: { gatewayName, webhookId } },
      data: {
        status: "IGNORED",
        error: `Không tìm thấy giao dịch nạp tiền cho mã ${paymentCode}`,
      },
    });
    return { success: false, reason: "Transaction not found" };
  }

  if (paymentTxn.status === "VERIFIED") {
    await prisma.paymentWebhook.update({
      where: { gatewayName_webhookId: { gatewayName, webhookId } },
      data: { processed: true, status: "ALREADY_VERIFIED" },
    });
    return { success: true, message: "Transaction already verified" };
  }

  // The intent states the amount the customer was asked to transfer. Paying a
  // different amount still moves real money into the account, so it is credited
  // — but it must be visible instead of passing as a normal deposit.
  const amountStatus = classifyDepositAmount(
    paymentTxn.amount.toString(),
    transferAmount,
  );
  const mismatchNote =
    amountStatus === "MATCH"
      ? null
      : describeDepositMismatch(
          amountStatus,
          paymentTxn.amount.toString(),
          String(transferAmount),
        );

  // A transfer that arrives after the intent expired (or was cancelled) is still
  // real money from this customer, so it is credited; the log keeps the timing
  // visible for support when the customer complains about the expired QR.
  if (paymentTxn.status === "EXPIRED" || paymentTxn.status === "CANCELLED") {
    logger.warn(
      {
        paymentCode,
        intentStatus: paymentTxn.status,
        expiresAt: paymentTxn.expiresAt,
      },
      "Late transfer arrived for a closed deposit intent; crediting the received amount",
    );
  }

  // Marking the deposit VERIFIED and crediting the wallet MUST commit together.
  // Splitting them let a failure in the credit step leave a deposit that the
  // gateway considers settled while the customer wallet never received it — and
  // every retry then short-circuited on `processed: true`, so it never healed.
  //
  // Both state changes are conditional updates, which serve as compare-and-set:
  // two webhooks (or a duplicate with a different provider id) can only win once.
  const settlement = await prisma.$transaction(
    async (tx) => {
      const claimedWebhook = await tx.paymentWebhook.updateMany({
        where: { gatewayName, webhookId, processed: false },
        data: { processed: true, processedAt: new Date(), status: "PROCESSED" },
      });
      if (claimedWebhook.count === 0) {
        return {
          credited: false as const,
          reason: "Webhook đã được xử lý trước đó",
        };
      }

      const verifiedDeposit = await tx.paymentTransaction.updateMany({
        where: { id: paymentTxn.id, status: { not: "VERIFIED" } },
        data: {
          status: "VERIFIED",
          receivedAmount: d(transferAmount).toFixed(2),
          paidAt: new Date(),
          verifiedAt: new Date(),
          gatewayTxnId: webhookId,
          gatewayResponse: JSON.stringify(payload),
        },
      });

      if (verifiedDeposit.count === 0) {
        await tx.paymentWebhook.update({
          where: { gatewayName_webhookId: { gatewayName, webhookId } },
          data: { status: "ALREADY_VERIFIED" },
        });
        return {
          credited: false as const,
          reason: "Giao dịch đã được xác nhận trước đó",
        };
      }

      const wallet = await creditWalletTx(tx, {
        userId: paymentTxn.userId,
        amount: d(transferAmount),
        transactionType: "DEPOSIT",
        referenceId: paymentTxn.id,
        idempotencyKey: depositIdempotencyKey(paymentTxn.id),
        description: `Nạp tiền qua VietQR (${paymentCode})`,
      });

      if (mismatchNote) {
        await tx.paymentWebhook.update({
          where: { gatewayName_webhookId: { gatewayName, webhookId } },
          data: { status: "PROCESSED_AMOUNT_MISMATCH", error: mismatchNote },
        });
      }

      return {
        credited: true as const,
        availableBalance: wallet.availableBalance,
      };
    },
    { maxWait: 10_000, timeout: 15_000 },
  );

  if (!settlement.credited) {
    logger.info(
      { webhookId, paymentCode, reason: settlement.reason },
      "Payment webhook matched a deposit that was already settled",
    );
    return { success: true, message: settlement.reason };
  }

  realtimeBus.publish({
    type: "wallet.updated",
    userId: paymentTxn.userId,
    payload: {
      amount: transferAmount,
      paymentCode,
      availableBalance: settlement.availableBalance,
    },
  });

  // A wrong-amount transfer is still real money, so it is credited; the alert is
  // what turns a silent discrepancy into something an operator can refund or
  // chase. Deduplicated per deposit, so a webhook retry cannot spam the mailbox.
  if (mismatchNote) {
    logger.warn(
      {
        webhookId,
        paymentCode,
        amountStatus,
        expected: paymentTxn.amount.toString(),
        received: transferAmount,
      },
      "Deposit settled with an amount that does not match the intent",
    );

    try {
      await sendAdminAlert({
        type: "DEPOSIT_AMOUNT_MISMATCH",
        subject: `[CẢNH BÁO] Nạp tiền ${paymentCode} lệch số tiền`,
        body: [
          "Kính gửi Admin,",
          "",
          `Mã nạp: ${paymentCode}`,
          `Số tiền yêu cầu: ${d(paymentTxn.amount).toFixed(2)}đ`,
          `Số tiền thực nhận: ${d(transferAmount).toFixed(2)}đ`,
          `Chênh lệch: ${mismatchNote}`,
          "",
          "Hệ thống đã cộng đúng số tiền thực nhận vào ví của khách.",
          "Vui lòng kiểm tra sao kê và liên hệ khách nếu cần thu thêm hoặc hoàn phần chênh lệch.",
          "",
          "Trân trọng,",
          "Hệ thống",
        ].join("\n"),
        dedupeKey: `deposit-mismatch-${paymentTxn.id}`,
      });
    } catch (err) {
      logger.error(
        { err, paymentCode },
        "Could not send deposit amount mismatch alert",
      );
    }
  }

  return {
    success: true,
    paymentCode,
    amount: transferAmount,
    amountStatus,
  };
}

export async function cancelDepositIntent(
  userId: string,
  identifier: string,
  reason: string = "Quá thời hạn 5 phút (Tự động hủy)",
) {
  const txn = await prisma.paymentTransaction.findFirst({
    where: {
      userId,
      OR: [{ id: identifier }, { paymentCode: identifier }],
    },
  });

  if (!txn) {
    throw new NotFoundError("Giao dịch nạp tiền");
  }

  if (txn.status === "VERIFIED") {
    return {
      cancelled: false,
      status: "VERIFIED",
      message: "Giao dịch đã được xác nhận thành công",
    };
  }

  if (txn.status === "CANCELLED" || txn.status === "EXPIRED") {
    return {
      cancelled: true,
      status: txn.status,
      message: "Giao dịch đã được hủy trước đó",
    };
  }

  const updated = await prisma.paymentTransaction.update({
    where: { id: txn.id },
    data: {
      status: "CANCELLED",
      failureReason: reason,
    },
  });

  return {
    cancelled: true,
    status: updated.status,
    message: "Đã hủy giao dịch nạp tiền",
  };
}
