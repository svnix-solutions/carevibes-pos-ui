"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { erpnext } from "@/lib/erpnext/client";
import { clinicToday } from "@/lib/date";
import { attachPhoto } from "@/lib/photo";
import { UPI_MODE } from "@/hooks/use-pos-context";
import type { ERPNextSalesInvoice } from "@/types/erpnext";

interface CollectPaymentInput {
  invoice: ERPNextSalesInvoice;
  modeOfPayment: string;
  amount: number;
  reference?: string;
  /** Screenshot of the payment — required for UPI. */
  photo?: File;
  /** The cashier's Employee, recorded as custom_collected_by (UPI only). */
  collectedBy?: string;
}

/**
 * Settle (all or part of) a pay-later invoice with a Payment Entry. When the
 * invoice becomes fully paid, ERPNext's "Doctor Margin on Payment" script
 * books the doctor's margin; a "Doctor Cash" payment is also recorded against
 * the doctor. A UPI payment's screenshot goes on custom_payment_proof, as the
 * phlebo app does for payments taken at home.
 */
export function useCollectPayment() {
  const queryClient = useQueryClient();

  return useMutation<{ name: string }, Error, CollectPaymentInput>({
    mutationFn: async ({ invoice, modeOfPayment, amount, reference, photo, collectedBy }) => {
      if (modeOfPayment === UPI_MODE && !(reference && photo)) {
        throw new Error("Enter the UPI reference and add the payment screenshot");
      }
      const { message } = await erpnext.callMethod<{ message: { account: string } }>(
        "erpnext.accounts.doctype.sales_invoice.sales_invoice.get_bank_cash_account",
        { mode_of_payment: modeOfPayment, company: invoice.company }
      );
      const today = clinicToday();
      const pe = await erpnext.createDoc<{ name: string }>("Payment Entry", {
        payment_type: "Receive",
        company: invoice.company,
        posting_date: today,
        mode_of_payment: modeOfPayment,
        party_type: "Customer",
        party: invoice.customer,
        paid_from: invoice.debit_to,
        paid_to: message.account,
        paid_amount: amount,
        received_amount: amount,
        source_exchange_rate: 1,
        target_exchange_rate: 1,
        // Required for bank-type modes; the invoice number keeps it traceable.
        reference_no: reference || invoice.name,
        reference_date: today,
        ...(collectedBy && { custom_collected_by: collectedBy }),
        references: [
          {
            reference_doctype: "Sales Invoice",
            reference_name: invoice.name,
            allocated_amount: amount,
          },
        ],
      });
      if (photo) {
        const proof = { doctype: "Payment Entry", name: pe.name, field: "custom_payment_proof" };
        const url = await attachPhoto(photo, proof, `payment-${pe.name}.jpg`);
        await erpnext.updateDoc("Payment Entry", pe.name, { custom_payment_proof: url });
      }
      await erpnext.submitDoc("Payment Entry", pe.name);
      return pe;
    },
    onSuccess: (_pe, { invoice }) => {
      queryClient.invalidateQueries({ queryKey: ["order", invoice.name] });
      queryClient.invalidateQueries({ queryKey: ["invoice-payments", invoice.name] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}
