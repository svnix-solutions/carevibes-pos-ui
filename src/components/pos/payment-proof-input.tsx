"use client";

import { useRef } from "react";
import { ImagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Picks the payment screenshot for a UPI tender. No `capture`, so a tablet
 * offers the gallery as well as the camera — the screenshot is often one the
 * patient has sent over.
 */
export function PaymentProofInput({
  value,
  onChange,
}: {
  value: File | null;
  onChange: (file: File | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          onChange(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
      />
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5">
          <span className="truncate text-sm">{value.name}</span>
          <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0" onClick={() => onChange(null)}>
            <X className="mr-1 h-4 w-4" /> Remove
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" className="h-10 w-full" onClick={() => input.current?.click()}>
          <ImagePlus className="mr-2 h-4 w-4" /> Add payment screenshot (required)
        </Button>
      )}
    </div>
  );
}
