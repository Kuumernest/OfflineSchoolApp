// web/src/pages/fees/ReceiptDialog.tsx
//
// One payment's receipt: shown, printed (or saved as PDF), shared.
//
// The phone asks "Share or Print?" for every receipt and says first when the
// paper will be provisional (mobile/app/admin/fees/[studentId].js:158-170
// offerReceipt; :138-156 sendReceipt). This is that, for the console.
//
// ── Which paper ───────────────────────────────────────────────────────────
//
// The sheet is never built here. GET /fees/receipt/:paymentId answers it:
//   - the server's official receipt (backend/src/routes/fees.routes.js:1134,
//     requirePermission("fees.view")), unchanged by this screen;
//   - on the desktop, for a payment whose create is still in this machine's
//     outbox, the PROVISIONAL receipt from the shared template
//     (desktop/src/main/api/handlers/receipts.js:86-133, same gate) — the
//     same template and fields the phone prints (mobile/src/services/
//     receipt.service.js:70-122): the PROVISIONAL heading, boxed statement and
//     watermark, the provisional reference, the amount, the child's balance as
//     known on this machine, the class, and who recorded it.
//
// Whether the paper came back provisional is read from the paper itself (the
// template's prov-banner, shared/receiptHtml.js:233), not from the row's
// flag: the sync can confirm the payment between the click and the answer, and
// the share sheet must not call an official receipt provisional.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Printer, Share2, Download } from "lucide-react";

import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/Toast";
import { getErrorMessage } from "@/lib/axios";
import { fetchReceiptHtml, provisionalReference } from "@/services/fee.service";
import { printHtml, shareHtml, canShareFiles, downloadHtml } from "@/print/document";

/** The provisional marking, as the shared template writes it (shared/receiptHtml.js:233). */
const isProvisionalPaper = (html: string | undefined): boolean =>
  typeof html === "string" && html.includes('class="prov-banner"');

interface ReceiptDialogProps {
  /** The payment whose receipt to show; null closes the dialog. */
  payment:     { _id: string; receiptNo?: string | null } | null;
  /** What the row knew when it was opened: still in this machine's outbox. */
  provisional: boolean;
  schoolId:    string;
  onClose:     () => void;
}

export default function ReceiptDialog({ payment, provisional, schoolId, onClose }: ReceiptDialogProps) {
  const { t, i18n } = useTranslation();
  const { toast }   = useToast();
  const [busy, setBusy] = useState<null | "print" | "share">(null);

  const lang = i18n?.language?.startsWith("fr") ? "fr" : "en";
  const paymentId = payment?._id ?? "";

  const htmlQ = useQuery({
    // The flag is in the key: a payment confirmed since the last look must
    // fetch again and get the server's official paper.
    queryKey: ["fees", "receiptHtml", paymentId, schoolId, lang, provisional],
    queryFn:  () => fetchReceiptHtml(paymentId, schoolId, lang),
    enabled:  Boolean(paymentId) && Boolean(schoolId),
    staleTime: 0,
    gcTime:    0,
    retry:     false,
  });

  const html = htmlQ.data;
  // Until the paper arrives, the row's word for it; then the paper's own.
  const isProvisional = html ? isProvisionalPaper(html) : provisional;
  const title = isProvisional ? t("receiptW.provisionalTitle") : t("receiptW.title");
  const shareable = useMemo(() => canShareFiles(), []);

  const fileName = useMemo(() => {
    const id = (payment?.receiptNo || provisionalReference(paymentId) || "receipt")
      .replace(/[^\w.-]+/g, "-");
    return isProvisional ? `${t("receiptW.provisionalFile")}-${id}` : `${t("receiptW.file")}-${id}`;
  }, [payment?.receiptNo, paymentId, isProvisional, t]);

  const doPrint = async () => {
    if (!html) return;
    setBusy("print");
    try {
      const ok = await printHtml(html);
      if (!ok) toast({ kind: "error", title, message: t("receiptW.printFailed") });
    } finally {
      setBusy(null);
    }
  };

  const doShare = async () => {
    if (!html) return;
    setBusy("share");
    try {
      const result = await shareHtml(html, { fileName, title });
      if (result === "unsupported") downloadHtml(html, fileName);
    } catch (err) {
      toast({ kind: "error", title, message: getErrorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal open={payment !== null} onClose={onClose} title={title} size="lg">
      <div className="space-y-4">
        {isProvisional && (
          <p
            role="note"
            className="rounded-control border border-warning-line bg-warning-soft px-3 py-2 text-sm text-warning-text"
          >
            {t("receiptW.provisionalHint")}
          </p>
        )}

        {htmlQ.isLoading ? (
          <div className="flex h-64 items-center justify-center">
            <Spinner />
          </div>
        ) : htmlQ.isError ? (
          <p role="alert" className="rounded-control bg-danger-soft px-3 py-2 text-sm text-danger-text">
            {t("receiptW.loadFailed")} {getErrorMessage(htmlQ.error)}
          </p>
        ) : html ? (
          <iframe
            srcDoc={html}
            sandbox="allow-same-origin"
            title={title}
            className="h-[60vh] w-full rounded-control border border-line bg-white"
          />
        ) : null}

        <p className="text-xs text-ink-muted">{t("receiptW.pdfHint")}</p>

        <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("receiptW.close")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            icon={shareable ? <Share2 className="h-4 w-4" /> : <Download className="h-4 w-4" />}
            onClick={() => void doShare()}
            disabled={!html || busy !== null}
            loading={busy === "share"}
          >
            {shareable ? t("receiptW.share") : t("receiptW.download")}
          </Button>
          <Button
            type="button"
            icon={<Printer className="h-4 w-4" />}
            onClick={() => void doPrint()}
            disabled={!html || busy !== null}
            loading={busy === "print"}
          >
            {t("receiptW.print")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
