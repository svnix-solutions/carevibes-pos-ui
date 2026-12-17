"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { erpnext, ERPNEXT_COMPANY } from "@/lib/erpnext/client";
import { clinicToday } from "@/lib/date";
import { calculateTotals, round2 } from "@/lib/cart/calculations";
import { attachPhoto } from "@/lib/photo";
import { UPI_MODE } from "@/hooks/use-pos-context";
import type {
  AppliedCoupon,
  CartDiscount,
  CartItem,
  CartLineTotals,
  CouponDiscounts,
  PaymentLine,
} from "@/lib/cart/types";
import type { ERPNextPatient } from "@/types/erpnext";
import type { TaxTemplateRow } from "@/hooks/use-tax-template";

interface CreateOrderInput {
  patient: ERPNextPatient;
  items: CartItem[];
  payments: PaymentLine[];
  cartDiscount?: CartDiscount | null;
  coupon?: AppliedCoupon | null;
  couponDiscounts?: CouponDiscounts;
  doctor?: string; // Supplier name for custom_doctor field on Sales Order
  posProfile: string; // POS Profile — required for an is_pos invoice
  /**
   * Bill now, collect later: the invoice is submitted unpaid (a normal credit
   * invoice, so the patient shows as owing) and settled later by a Payment
   * Entry from the order screen. The doctor's margin waits until it's paid.
   */
  payLater?: boolean;
  lab?: string; // Supplier name for custom_lab field on Sales Order
  /** Mark the order as a home collection once it's billed. */
  homeCollection?: { address: string; date: string; time: string };
  taxTemplate?: string; // Sales Taxes and Charges Template name
  taxRows?: TaxTemplateRow[]; // Tax rows from Sales Taxes template (required for API-created docs)
}

/** Totals as ERPNext computed them — the authoritative figures for the receipt. */
export interface ErpNextTotals {
  net_total: number;
  total_taxes_and_charges: number;
  discount_amount: number;
  grand_total: number;
  rounded_total?: number;
}

export interface CreateOrderResult {
  salesOrder: { name: string };
  salesInvoice: { name: string };
  erpnextTotals: ErpNextTotals | null;
  /** Set when ERPNext's grand total differs from what the cashier was shown. */
  totalMismatch: { expected: number; actual: number } | null;
  /** The sale went through, but marking it a home collection failed. */
  homeCollectionError: string | null;
}

/**
 * Build the item rows for a selling document.
 *
 * `price_list_rate` is sent explicitly to pin the discount base to the price
 * the cashier actually saw. ERPNext computes a line discount as a percentage
 * *of price_list_rate*, so if we omit it, ERPNext resolves the base from the
 * Price List instead — which need not match the catalogue rate the POS quoted,
 * and the discount silently lands on a different number than the one on screen.
 */
function toDocItems(
  items: CartItem[],
  lines: CartLineTotals[],
  salesOrder?: { name: string; items: { name: string }[] }
) {
  return items.map((item, i) => {
    const line = lines[i];
    return {
      item_code: item.item_code,
      item_name: item.item_name,
      qty: item.quantity,
      uom: item.uom,
      price_list_rate: item.rate,
      rate: line.netRate,
      // Pin the template the till charged on. ERPNext keeps a template it
      // also considers valid, so the invoice's GST matches what was collected
      // (and any disagreement surfaces in the read-back below).
      ...(item.itemTaxTemplate && { item_tax_template: item.itemTaxTemplate }),
      ...(line.discountPercent > 0 && {
        discount_percentage: line.discountPercent,
        // ERPNext's item-level discount_amount is per UNIT — it is deducted
        // from price_list_rate to give rate — not per line.
        discount_amount: round2(item.rate - line.netRate),
      }),
      // so_detail (the order's row) is what ERPNext bills against. With only
      // sales_order set, the order stays "Not Billed" and turns Overdue.
      ...(salesOrder && {
        sales_order: salesOrder.name,
        so_detail: salesOrder.items[i].name,
      }),
    };
  });
}

/**
 * Document-level discount fields.
 *
 * Applied on "Net Total" rather than "Grand Total" so the discount reduces the
 * taxable value before GST is charged, instead of being taken off a
 * tax-inclusive figure. This also matches how the cart totals are computed.
 */
function toDocDiscount(cartDiscount: CartDiscount | null | undefined, amount: number) {
  if (amount <= 0) return {};
  return {
    apply_discount_on: "Net Total",
    discount_amount: amount,
    ...(cartDiscount?.type === "percent" && {
      additional_discount_percentage: cartDiscount.value,
    }),
  };
}

export function useCreateOrder() {
  const queryClient = useQueryClient();

  return useMutation<CreateOrderResult, Error, CreateOrderInput>({
    mutationFn: async ({
      patient,
      items,
      payments,
      cartDiscount,
      coupon,
      couponDiscounts,
      doctor,
      posProfile,
      payLater,
      lab,
      homeCollection,
      taxTemplate,
      taxRows,
    }) => {
      if (!payLater && payments.some((p) => p.method === UPI_MODE && !(p.reference && p.photo))) {
        throw new Error("Enter the UPI reference and add the payment screenshot for each UPI payment");
      }

      // Clinic's calendar day — a 2 AM sale must not be booked to yesterday (UTC).
      const today = clinicToday();
      const totals = calculateTotals(items, {
        cartDiscount,
        couponDiscounts,
        couponApplied: Boolean(coupon),
      });

      // The coupon's discount is already baked into each line's
      // discount_percentage above, so ERPNext must not apply the underlying
      // Pricing Rule a second time on top of an already-discounted rate.
      // Scoped to coupon sales so ordinary ones keep whatever automatic
      // pricing rules the ERP may gain later.
      const couponFields = coupon
        ? { ignore_pricing_rule: 1 as const }
        : {};
      const discountFields = toDocDiscount(cartDiscount, totals.cartDiscountAmount);

      const taxFields = {
        ...(taxTemplate && { taxes_and_charges: taxTemplate }),
        ...(taxRows?.length && {
          taxes: taxRows.map((row) => ({
            charge_type: row.charge_type,
            account_head: row.account_head,
            rate: row.rate,
            description: row.description,
          })),
        }),
      };

      // Step 1: Create Sales Order
      // Rows come back in the order sent, so row i matches cart line i.
      const salesOrder = await erpnext.createDoc<{ name: string; items: { name: string }[] }>(
        "Sales Order",
        {
          customer: patient.customer,
          company: ERPNEXT_COMPANY,
          transaction_date: today,
          delivery_date: today,
          order_type: "Sales",
          // The POS never makes Delivery Notes, so the order is complete once
          // billed. Without this it waits for a delivery and shows Overdue.
          skip_delivery_note: 1,
          // Which patient the order is for. The phlebo collection scripts read
          // it, and otherwise have to guess the patient from the customer.
          custom_patient: patient.name,
          ...(doctor && { custom_doctor: doctor }),
          ...(lab && { custom_lab: lab }),
          ...taxFields,
          ...discountFields,
          ...couponFields,
          items: toDocItems(items, totals.lines),
        }
      );

      // Step 2: Submit Sales Order (with retry for TimestampMismatchError)
      await erpnext.submitDoc("Sales Order", salesOrder.name);

      // Step 3: Create Sales Invoice linked to Sales Order
      const salesInvoice = await erpnext.createDoc<{ name: string }>(
        "Sales Invoice",
        {
          customer: patient.customer,
          // Healthcare's patient link: the invoice print format reads the
          // patient's age and gender through it.
          patient: patient.name,
          company: ERPNEXT_COMPANY,
          posting_date: today,
          // Marks it as a POS bill for the Orders screen, paid or not.
          custom_pos_order: 1,
          ...(payLater
            ? { is_pos: 0, due_date: today }
            : { is_pos: 1, pos_profile: posProfile }),
          ...taxFields,
          ...discountFields,
          ...couponFields,
          // Recorded on the invoice only, never on the Sales Order. ERPNext
          // increments a coupon's `used` counter when a document carrying it
          // is submitted, and this flow submits both — so putting the code on
          // both would spend two of the coupon's uses for a single sale.
          ...(coupon && { coupon_code: coupon.name }),
          items: toDocItems(items, totals.lines, salesOrder),
          ...(!payLater && {
            payments: payments.map((p) => ({
              mode_of_payment: p.method,
              amount: p.amount,
              ...(p.reference && { reference_no: p.reference }),
            })),
          }),
        }
      );

      // UPI screenshots go on the invoice while it's still a draft, so a
      // failed upload stops the sale instead of leaving a UPI payment unproven.
      for (const [i, p] of payments.entries()) {
        if (payLater || !p.photo) continue;
        await attachPhoto(
          p.photo,
          { doctype: "Sales Invoice", name: salesInvoice.name },
          `payment-${salesInvoice.name}-${i + 1}.jpg`
        );
      }

      // Step 4: Submit Sales Invoice (with retry for TimestampMismatchError)
      await erpnext.submitDoc("Sales Invoice", salesInvoice.name);

      // The sale is committed from here, so a failure must not look like a
      // failed sale: it's reported on the receipt, and the order can be fixed
      // by hand in ERPNext.
      let homeCollectionError: string | null = null;
      if (homeCollection) {
        try {
          await erpnext.callMethod("phlebo_pos_set_home", {
            sales_order: salesOrder.name,
            patient: patient.name,
            ...homeCollection,
          });
        } catch (err) {
          homeCollectionError = err instanceof Error ? err.message : "Unknown error";
        }
      }

      // Step 5: Read back what ERPNext actually booked. The POS and ERPNext
      // each compute totals, so this is the only way to know they agree — and
      // with is_pos the payment was already collected against our figure.
      let erpnextTotals: ErpNextTotals | null = null;
      let totalMismatch: CreateOrderResult["totalMismatch"] = null;
      try {
        const booked = await erpnext.getDoc<ErpNextTotals>(
          "Sales Invoice",
          salesInvoice.name
        );
        erpnextTotals = {
          net_total: booked.net_total,
          total_taxes_and_charges: booked.total_taxes_and_charges,
          discount_amount: booked.discount_amount,
          grand_total: booked.grand_total,
          rounded_total: booked.rounded_total,
        };
        if (round2(booked.grand_total) !== round2(totals.grandTotal)) {
          totalMismatch = {
            expected: round2(totals.grandTotal),
            actual: round2(booked.grand_total),
          };
        }
      } catch {
        // Read-back is diagnostic only — the sale is already committed.
      }

      return { salesOrder, salesInvoice, erpnextTotals, totalMismatch, homeCollectionError };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}
