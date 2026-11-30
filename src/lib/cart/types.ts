/** How a discount was expressed: a percentage, or a flat rupee amount.
 *  ERPNext stores percent-of-base, so "amount" is normalised at calc time. */
export type DiscountType = "percent" | "amount";

/** A coupon resolved against ERPNext and held on the cart.
 *
 *  `name` is the Coupon Code *document* name, which is what ERPNext's pricing
 *  engine and the `coupon_code` link field expect — not the code string the
 *  cashier types. The two differ (doc "Nitin 10" carries code "NITIN10"), and
 *  passing the code string silently yields no discount at all.
 */
export interface AppliedCoupon {
  /** Coupon Code document name — what ERPNext wants. */
  name: string;
  /** The code as typed/stored, for display. */
  code: string;
  pricingRule?: string;
}

/** Per-item discount percentages granted by a coupon, keyed by item_code. */
export type CouponDiscounts = Record<string, number>;

/** A cart-level (whole-bill) discount, applied after per-line discounts. */
export interface CartDiscount {
  type: DiscountType;
  value: number;
}

export interface CartItem {
  item_code: string;
  item_name: string;
  /** Undiscounted unit price. Maps to ERPNext's price_list_rate. */
  rate: number;
  quantity: number;
  uom: string;
  image?: string;
  item_group?: string;
  /**
   * Resolved GST percent for this line. Set fresh from the tax config on every
   * render (see useCartTax) — any value persisted with the cart is ignored.
   */
  taxRate?: number;
  /** Item Tax Template the rate came from; sent on the invoice line. */
  itemTaxTemplate?: string;
  discountType?: DiscountType;
  /** Percent (0-100) or a flat amount off the whole line, per discountType. */
  discountValue?: number;
}

/** An ERPNext Mode of Payment name, as allowed by the user's POS Profile. */
export type PaymentMethod = string;

export interface PaymentLine {
  method: PaymentMethod;
  /** Mode of Payment type — "Cash" tenders can give change. */
  type?: "Cash" | "Bank" | "General" | "Phone";
  amount: number;
  /** UPI reference (UTR) or card slip number — required for UPI. */
  reference?: string;
  /** Screenshot of the payment — required for UPI. */
  photo?: File;
}

/** Resolved money for a single cart line, at the precision ERPNext books at. */
export interface CartLineTotals {
  item_code: string;
  /** rate x qty, before any discount. */
  gross: number;
  /** The line's own discount only — excludes any share of the cart discount. */
  discountAmount: number;
  /** gross - discountAmount. */
  net: number;
  /** Effective unit rate after the line discount — ERPNext's `rate`. */
  netRate: number;
  /** Line discount normalised to a percent, for ERPNext discount_percentage. */
  discountPercent: number;
  /** Which source won this line. Coupon and manual do not stack. */
  discountSource: "manual" | "coupon" | null;
  /** net, less this line's proportional share of the cart-level discount. */
  taxable: number;
  taxRate: number;
  taxAmount: number;
}

export interface CartTotals {
  /** Gross of all lines, before any discount. */
  subtotal: number;
  /** Sum of per-line discounts the cashier gave. Counts against the cap. */
  lineDiscountAmount: number;
  /** Sum of per-line discounts a coupon gave. Exempt from the cashier cap. */
  couponDiscountAmount: number;
  /** subtotal - lineDiscountAmount. ERPNext's net_total. */
  netTotal: number;
  /** Whole-bill discount, applied to netTotal. */
  cartDiscountAmount: number;
  /** Everything the patient saved: line discounts + cart discount. */
  discountAmount: number;
  /** Rupee ceiling on total discount for this cart (MAX_DISCOUNT_PERCENT). */
  maxDiscount: number;
  /** Rupees of discount still available under that ceiling. */
  discountAllowance: number;
  taxAmount: number;
  grandTotal: number;
  itemCount: number;
  lines: CartLineTotals[];
}
