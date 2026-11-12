"use client";

import { useState, type FormEvent } from "react";
import { btn, inputCls } from "@/components/ui/primitives";

/** Search input that commits on Enter / button. Remount with a new `key` to reset from the URL. */
export function SearchBox({ initial, placeholder, onSearch }: { initial: string; placeholder: string; onSearch: (q: string) => void }) {
  const [value, setValue] = useState(initial);
  function submit(e: FormEvent) {
    e.preventDefault();
    onSearch(value.trim());
  }
  return (
    <form role="search" onSubmit={submit} className="flex min-w-0 flex-1 gap-2 sm:max-w-sm">
      <label className="sr-only" htmlFor="admin-search">
        Search
      </label>
      <input
        id="admin-search"
        type="search"
        className={inputCls}
        placeholder={placeholder}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit" className={`${btn.base} ${btn.secondary}`}>
        Search
      </button>
    </form>
  );
}
