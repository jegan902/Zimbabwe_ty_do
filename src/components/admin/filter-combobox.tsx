"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FilterOption {
  value: string;
  label: string;
}

/**
 * Filter control that is both a text box and a dropdown: type to narrow the
 * list, or open it and click. A plain `<select>` cannot be searched, which
 * breaks down as soon as the list is a real catalogue (categories, suppliers).
 */
export function FilterCombobox({
  icon: Icon,
  label,
  value,
  onChange,
  options,
  className,
  neutralValues = ["", "ALL"],
  emptyLabel = "Không có kết quả phù hợp",
}: {
  icon?: LucideIcon;
  /** Read out to screen readers; the box itself shows the chosen option. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: FilterOption[];
  className?: string;
  /** Values that mean “no filter” and keep the neutral look. */
  neutralValues?: string[];
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const selected = options.find((option) => option.value === value);
  const isActive = !neutralValues.includes(value);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) =>
      option.label.toLowerCase().includes(needle),
    );
  }, [options, query]);

  // A click anywhere else closes the list and drops whatever was typed but
  // never chosen, so the box always shows the filter that is actually applied.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const openList = () => {
    setOpen(true);
    setQuery("");
    // Start on the applied option so Enter keeps it instead of jumping.
    setHighlight(
      Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
    );
  };

  const commit = (option: FilterOption) => {
    onChange(option.value);
    close();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setHighlight(0);
        return;
      }
      if (filtered.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((current) => {
        const next = current + step;
        if (next < 0) return filtered.length - 1;
        if (next >= filtered.length) return 0;
        return next;
      });
      return;
    }

    if (event.key === "Enter") {
      const option = filtered[highlight];
      if (open && option) {
        event.preventDefault();
        commit(option);
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      close();
      inputRef.current?.blur();
    }
  };

  return (
    <div ref={containerRef} className={cn("relative min-w-0", className)}>
      {Icon && (
        <Icon
          className={cn(
            "pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2",
            isActive ? "text-primary" : "text-muted-foreground",
          )}
        />
      )}
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        value={open ? query : (selected?.label ?? "")}
        placeholder={selected?.label ?? options[0]?.label ?? ""}
        onFocus={openList}
        // The box keeps focus after a pick or a manual close, so a second click
        // would never fire `focus`; reopen explicitly.
        onClick={() => {
          if (!open) openList();
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          setHighlight(0);
        }}
        onKeyDown={handleKeyDown}
        autoComplete="off"
        className={cn(
          "h-8 w-full cursor-text truncate rounded-lg border bg-background pr-7 text-[11px] font-semibold transition-colors placeholder:font-semibold placeholder:text-foreground hover:border-primary/40 focus:border-primary focus:outline-none",
          Icon ? "pl-8" : "pl-3",
          isActive
            ? "border-primary/40 bg-primary/5 text-primary"
            : "text-foreground",
        )}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={open ? "Đóng danh sách lọc" : "Mở danh sách lọc"}
        onClick={() => {
          if (open) {
            close();
          } else {
            inputRef.current?.focus();
            openList();
          }
        }}
        className="absolute right-0 top-0 flex h-8 w-7 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <ChevronDown
          className={cn("h-3 w-3 transition-transform", open && "rotate-180")}
        />
      </button>

      {open && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 min-w-full overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {filtered.length === 0 ? (
            <li className="px-2.5 py-2 text-[11px] text-muted-foreground">
              {emptyLabel}
            </li>
          ) : (
            filtered.map((option, index) => {
              const isSelected = option.value === value;
              return (
                <li key={option.value || "__all__"} role="presentation">
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlight(index)}
                    onClick={() => commit(option)}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[11px] transition-colors",
                      index === highlight ? "bg-muted/70" : "hover:bg-muted/50",
                      isSelected
                        ? "font-bold text-primary"
                        : "font-semibold text-foreground",
                    )}
                  >
                    <span className="truncate">{option.label}</span>
                    {isSelected && <Check className="h-3 w-3 shrink-0" />}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}
