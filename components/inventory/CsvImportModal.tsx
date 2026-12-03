/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FileUp, CheckCircle, RefreshCw, UploadCloud, XCircle, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { formatMoney } from "@/lib/utils/money";

interface CsvImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

// [v4.7] The SERVER-supplied receiving defaults — { businessDate, minDate }
// from GET /api/receipts/defaults. One receipt is created per import FILE,
// dated with this business date (never the device clock); if the request
// fails, committing is disabled (no fallback).
interface ReceivingDefaults {
  businessDate: string;
  minDate: string;
}

// [FIX] Field names now match NewProductImportData / PriceUpdateImportData
// in lib/inventory/csv-parser.ts exactly — this is exactly what
// /api/inventory/import/preview actually returns as of that file's
// currency-safety fix (priceUSD/currentPriceUSD/newPriceUSD do not exist
// anywhere in the schema or this codebase since v3.1; see T1 acceptance
// criteria). The previous version's stale field names caused a guaranteed
// runtime crash (`.toFixed()` on `undefined`) the moment either tab
// rendered — this is what actually broke, not a cosmetic mismatch.
interface NewProductRow {
  lineNumber: number;
  /**
   * [v4.5] The row's full confirmed barcode set — zero, one, or many, each with
   * the source the merchant stated for it. This is what the server's
   * NewProductImportData carries, and what the commit request must echo back.
   */
  barcodes?: Array<{ barcode: string; barcodeSource: "GS1" | "INTERNAL" }>;
  /**
   * [DEPRECATED — display fallback only] The pre-v4.5 single scalar. A preview
   * produced by an older server build still sends this and no `barcodes`; it is
   * never sent back in the commit request (the row is re-previewed first).
   */
  barcode?: string;
  name: string;
  category?: string;
  unitName: string;
  conversionFactor: string | number;
  priceWholesale: string | number;
  pricingCurrency?: "SYP" | "USD";
  /** [v4.4, Section 10.2] The merchant-supplied SUFFIX only — never a full pre-formatted batch number. */
  initialBatchNumber?: string;
  initialQuantity?: string | number;
  /** [v4.4, T4g] Cost per base unit, always SYP. Required for a net-new-batch row. */
  costPrice?: string | number;
  batchNumber?: string;
  quantity?: string | number;
  expiryDate?: string;
}

interface PriceUpdateRow {
  lineNumber: number;
  barcode: string;
  productName: string;
  unitName: string;
  currentPriceWholesale: string | number;
  newPriceWholesale: string | number;
  pricingCurrency: "SYP" | "USD";
  unitId: string;
}

interface RejectedRow {
  lineNumber: number;
  rowContent: string;
  reason: string;
}

interface PreviewData {
  summary: {
    totalRows: number;
    newProductsCount: number;
    priceUpdatesCount: number;
    rejectedRowsCount: number;
  };
  newProducts: NewProductRow[];
  priceUpdates: PriceUpdateRow[];
  rejectedRows: RejectedRow[];
}

// [FIX — critical] `skippedPriceUpdates` was previously typed as `number`.
// The actual server response (CommitCsvImportResult in csv-parser.ts)
// returns an ARRAY of detail objects — the exact same shape as
// `failedPriceUpdates` right below it. Because `const data = await
// res.json()` is untyped (`any`), TypeScript never caught the mismatch at
// `setCommitResult(data.result)` — the array flowed straight into a field
// declared `number` with zero compile error. Every downstream `> 0`
// comparison against this field then compared an array to a number,
// which JS coerces to NaN, and `NaN > 0` is always false: a skipped price
// update (e.g. because the row meant to create its target unit earlier in
// the same file had itself failed) could never surface to the merchant —
// not in the summary count, not in `hasPartialFailure`, and there was no
// per-row detail list for it at all (unlike failedNewProducts/
// failedPriceUpdates, which do get one). Fixed by typing it correctly and
// adding the matching detail-list rendering below.
interface CommitResult {
  createdProductsCount: number;
  updatedPricesCount: number;
  skippedPriceUpdates: { lineNumber: number; barcode: string; unitName: string; reason: string }[];
  failedNewProducts: { lineNumber: number; name: string; barcode?: string; reason: string }[];
  failedPriceUpdates: { lineNumber: number; barcode: string; unitName: string; reason: string }[];
}

export function CsvImportModal({ open, onOpenChange, onSuccess }: CsvImportModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [loadingCommit, setLoadingCommit] = useState(false);
  const [commitResult, setCommitResult] = useState<CommitResult | null>(null);
  // [v4.7] File-level receiving fields for the ONE receipt this file creates.
  const [receivingDefaults, setReceivingDefaults] = useState<ReceivingDefaults | null>(null);
  const [purchaseDate, setPurchaseDate] = useState<string>("");
  const [supplierName, setSupplierName] = useState<string>("");

  // [v4.7] Fetch the server's receiving defaults whenever the modal is open.
  // On failure: null defaults → committing is disabled; there is
  // deliberately NO device-clock fallback.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/receipts/defaults");
        if (!res.ok) throw new Error("defaults unavailable");
        const data: ReceivingDefaults = await res.json();
        if (cancelled) return;
        setReceivingDefaults(data);
        setPurchaseDate((prev) => prev || data.businessDate);
      } catch {
        if (cancelled) return;
        setReceivingDefaults(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const resetAll = () => {
    setFile(null);
    setPreview(null);
    setCommitResult(null);
    // [v4.7] Drop server defaults + receipt fields so a reopen refetches them.
    setReceivingDefaults(null);
    setPurchaseDate("");
    setSupplierName("");
  };

  const resetToFilePicker = () => {
    setFile(null);
    setPreview(null);
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetAll();
    }
    onOpenChange(nextOpen);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setFile(e.target.files[0]);
      setPreview(null);
      setCommitResult(null);
    }
  };

  // [v4.4, Sections 10.2 + T4g] The downloadable CSV template T3d's
  // acceptance criteria call for ("a downloadable CSV template, plus a hint
  // next to the upload field"). Generated CLIENT-side as a Blob — there is
  // no server route for it, and none is needed: the column set is a
  // presentation concern, while every rule it hints at is enforced
  // server-side by csv-parser.ts regardless of what a file contains.
  //
  // The two rules this template must never be silent about:
  //   1. initialBatchNumber is a SUFFIX ONLY. The stored value always
  //      carries the server-generated date prefix, so "INV4471" becomes
  //      "2026-09-27-INV4471" — and "2026-09-27-INV4471" typed into the
  //      column would become "2026-09-27-2026-09-27-INV4471".
  //   2. The cost column is ALWAYS SYP and ALWAYS per the product's BASE
  //      unit. Unlike the interactive screens — single-batch entry and the
  //      multi-product receipt screen, where the merchant types a TOTAL for
  //      a received quantity and the system derives the per-base-unit
  //      figure — CSV import is bulk and non-interactive, so there is no
  //      quantity/total pair to derive from: the column IS the per-base-unit
  //      price, taken as-is, never divided by the row's own
  //      conversionFactor, and never affected by the pricingCurrency column.
  //      The template states this in the COLUMN NAME itself
  //      ("costPricePerBaseUnit", not a bare "costPrice") — and the parser
  //      accepts it unchanged, because csv-parser.ts's
  //      normalizeHeaderKey() already lists "costpriceperbaseunit" as one of
  //      costPrice's aliases.
  // [v4.5] TWO barcode columns now:
  //   1. `barcodes` — the DELIMITED list of every barcode that unit carries
  //      (separate values with a semicolon `;`). Leave it empty for a unit with
  //      no barcode at all: zero barcodes is a normal, fully supported state.
  //   2. `barcodeSource` — MANDATORY for any row that lists a barcode, and
  //      mandatory per ROW rather than per value (one CSV cell cannot carry a
  //      per-barcode source). Exactly one of: GS1 or INTERNAL. It is never
  //      guessed from the digits — a 13-digit number is not automatically GS1.
  //      A price-only row (one whose barcode already exists) may leave it empty,
  //      because no barcode row is written for such a row.
  const CSV_TEMPLATE_HEADER =
    "barcodes,barcodeSource,name,category,unitName,conversionFactor,priceWholesale,pricingCurrency,initialBatchNumber,initialQuantity,costPricePerBaseUnit,expiryDate";
  const CSV_TEMPLATE_EXAMPLE_ROWS = [
    // New product + initial batch.
    // Two barcodes belong to the same unit, separated by ";".
    "6210001234567;6210001234568,GS1,رز الشعلان,مواد غذائية,كيس 5كغ,1,150000,SYP,INV4471,20,120000,2027-06-30",

    // Existing product: update its wholesale price only.
    // No initial batch, quantity, cost price, or barcode source is needed.
    "6281007001,,حليب نادك,ألبان,كرتونة,1,85000,SYP,,,,",
  ];

  /**
   * [v4.5] Renders ONE preview row's barcodes for the merchant.
   *
   * `barcodes` is authoritative and always preferred; the legacy single
   * `barcode` scalar is consulted only for a preview produced by an older
   * server build. Each value is shown with its confirmed source, because the
   * source is the part a merchant is most likely to have got wrong and it is
   * exactly what the server will store.
   */
  const barcodeLabel = (row: {
    barcodes?: Array<{ barcode: string; barcodeSource: string }>;
    barcode?: string;
  }): string => {
    if (row.barcodes && row.barcodes.length > 0) {
      return row.barcodes.map((b) => `${b.barcode} (${b.barcodeSource})`).join("، ");
    }
    return row.barcode || "";
  };

  const handleDownloadTemplate = () => {
    // The leading BOM keeps Arabic column values readable when the file is
    // opened in Excel, which otherwise assumes the system's legacy encoding.
    const csv = "\uFEFF" + [CSV_TEMPLATE_HEADER, ...CSV_TEMPLATE_EXAMPLE_ROWS].join("\r\n") + "\r\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "inventory-import-template.csv";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleUploadAndPreview = async () => {
    if (!file) {
      toast.error("يرجى اختيار ملف CSV أولاً.");
      return;
    }

    setLoadingPreview(true);

    try {
      const csvText = await file.text();

      const res = await fetch("/api/inventory/import/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvString: csvText }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.message || "حدث خطأ أثناء معاينة الاستيراد.");
      }

      setPreview(data.preview);
      toast.success("تم تحليل الملف وإظهار المعاينة بنجاح.");
    } catch (err: any) {
      toast.error(err.message || "فشلت عملية التحليل.");
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleCommitImport = async () => {
    if (!preview) return;

    if (preview.newProducts.length === 0 && preview.priceUpdates.length === 0) {
      toast.error("لا توجد بيانات صالحة للاستيراد.");
      return;
    }

    // [v4.7] The purchase date must exist and be within the SERVER-provided
    // window (minDate..businessDate) — plain string comparisons against the
    // server's own values; the device clock is never consulted. If the
    // defaults request failed, committing is blocked: no device-date fallback.
    if (!receivingDefaults || !purchaseDate) {
      toast.error(
        "تعذّر تحميل تاريخ الاستلام من الخادم — لا يمكن الاستيراد بدونه (لا يُستخدم تاريخ الجهاز أبداً)."
      );
      return;
    }
    if (purchaseDate > receivingDefaults.businessDate) {
      toast.error("لا يمكن تسجيل استلام بتاريخ في المستقبل.");
      return;
    }
    if (purchaseDate < receivingDefaults.minDate) {
      toast.error("لا يمكن تسجيل استلام بتاريخ أقدم من سنتين (730 يوماً).");
      return;
    }

    setLoadingCommit(true);

    try {
      const res = await fetch("/api/inventory/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newProducts: preview.newProducts,
          priceUpdates: preview.priceUpdates,
          // [v4.7] ONE receipt per import FILE, dated with the SERVER's
          // business date + optional supplier — both persisted on it.
          purchaseDate,
          ...(supplierName.trim() ? { supplierName: supplierName.trim() } : {}),
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.message || "حدث خطأ أثناء تنفيذ الاستيراد.");
      }

      onSuccess();

      if (data.hasFailures) {
        setCommitResult(data.result);
        toast.warning(data.message || "تم الاستيراد جزئياً مع بعض الأخطاء.");
      } else {
        toast.success(data.message || "تم تنفيذ الاستيراد بنجاح!");
        handleClose(false);
      }
    } catch (err: any) {
      toast.error(err.message || "فشلت عملية حفظ الاستيراد.");
    } finally {
      setLoadingCommit(false);
    }
  };

  const canCommit =
    !!preview &&
    (preview.newProducts.length > 0 || preview.priceUpdates.length > 0) &&
    // [v4.7] Committing is only possible once the SERVER's receiving
    // defaults are known and a purchase date inside their window is chosen —
    // there is deliberately no device-clock fallback.
    !!receivingDefaults &&
    !!purchaseDate &&
    purchaseDate <= receivingDefaults.businessDate &&
    purchaseDate >= receivingDefaults.minDate;

  // [FIX — critical] `.length`, not a truthy/numeric comparison on the
  // array itself. See the CommitResult interface comment above for the
  // full failure mode this fixes.
  const hasPartialFailure =
    !!commitResult &&
    (commitResult.failedNewProducts.length > 0 ||
      commitResult.skippedPriceUpdates.length > 0 ||
      commitResult.failedPriceUpdates.length > 0);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-3xl sm:max-w-3xl max-h-[90vh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0" dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            <FileUp className="w-5 h-5 text-blue-600" />
            <span>الاستيراد الجماعي (CSV Bulk Import)</span>
          </DialogTitle>
          <DialogDescription>
            قم برفع ملف CSV لمعاينة التعديلات والتأكد من سلامة البيانات قبل حفظها نهائياً.
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-5 py-2">
          {hasPartialFailure && commitResult && (
            <div className="p-4 rounded-xl border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/20 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span className="font-semibold text-sm text-amber-800 dark:text-amber-300">
                  تم إنشاء {commitResult.createdProductsCount} منتج وتحديث {commitResult.updatedPricesCount} سعر.
                  {commitResult.failedNewProducts.length > 0 &&
                    ` تعذّر إنشاء ${commitResult.failedNewProducts.length} منتج.`}
                  {/* [FIX] `.length`, not the array itself — see interface comment above. */}
                  {commitResult.skippedPriceUpdates.length > 0 &&
                    ` تم تجاهل ${commitResult.skippedPriceUpdates.length} تحديث سعر (الوحدة غير موجودة).`}
                  {commitResult.failedPriceUpdates.length > 0 &&
                    ` تعذّر تنفيذ ${commitResult.failedPriceUpdates.length} تحديث سعر بسبب خطأ غير متوقع.`}
                </span>
              </div>

              {commitResult.failedNewProducts.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">منتجات لم يتم إنشاؤها:</p>
                  {commitResult.failedNewProducts.map((row) => (
                    <div
                      key={`np-${row.lineNumber}`}
                      className="p-2.5 bg-white dark:bg-zinc-900 rounded-lg border border-amber-200 dark:border-amber-900/50 text-xs"
                    >
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        السطر {row.lineNumber} — {row.name}
                        {row.barcode ? ` (${row.barcode})` : ""}:
                      </span>{" "}
                      <span className="text-amber-700 dark:text-amber-400">{row.reason}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* [FIX] New — renders failedPriceUpdates the same way
                  failedNewProducts is rendered above. Previously these
                  rows existed on the server response but were never shown
                  anywhere in this modal. */}
              {commitResult.failedPriceUpdates.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">تحديثات أسعار فشلت:</p>
                  {commitResult.failedPriceUpdates.map((row) => (
                    <div
                      key={`pu-${row.lineNumber}`}
                      className="p-2.5 bg-white dark:bg-zinc-900 rounded-lg border border-amber-200 dark:border-amber-900/50 text-xs"
                    >
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        السطر {row.lineNumber} — {row.unitName} ({row.barcode}):
                      </span>{" "}
                      <span className="text-amber-700 dark:text-amber-400">{row.reason}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* [FIX — new] Per-row detail list for skippedPriceUpdates,
                  matching the failedNewProducts/failedPriceUpdates pattern
                  above. Previously this data existed on the server
                  response (with a real `reason` per row, e.g. "the unit
                  this barcode was supposed to create earlier in this file
                  never got created") but the modal only ever rendered a
                  single generic sentence below — and that sentence could
                  never even appear due to the array/number bug fixed
                  above. Every skipped row's specific reason is now
                  visible, not just a bare count. */}
              {commitResult.skippedPriceUpdates.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                    تحديثات أسعار تم تجاهلها (الوحدة غير موجودة):
                  </p>
                  {commitResult.skippedPriceUpdates.map((row) => (
                    <div
                      key={`skip-${row.lineNumber}`}
                      className="p-2.5 bg-white dark:bg-zinc-900 rounded-lg border border-amber-200 dark:border-amber-900/50 text-xs"
                    >
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        السطر {row.lineNumber} — {row.unitName} ({row.barcode}):
                      </span>{" "}
                      <span className="text-amber-700 dark:text-amber-400">{row.reason}</span>
                    </div>
                  ))}
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    يُنصح بإعادة معاينة الملف واستيراده من جديد للتأكد من سلامة البيانات.
                  </p>
                </div>
              )}

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleClose(false)}
                className="text-xs"
              >
                إغلاق
              </Button>
            </div>
          )}

          {!hasPartialFailure && (
            <>
              <div className="p-4 border-2 border-dashed border-zinc-200 dark:border-zinc-800 rounded-xl flex flex-col items-center justify-center bg-zinc-50 dark:bg-zinc-900/50 text-center">
                <UploadCloud className="w-8 h-8 text-zinc-400 mb-2" />
                <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  اختر ملف CSV من جهازك
                </p>
                {/* [FIX] "السعر (USD)" removed from the hint — priceWholesale
                    is denominated in whichever pricingCurrency the row
                    specifies (SYP by default if omitted, never assumed
                    USD). The old wording directly encouraged the exact
                    currency-mixup csv-parser.ts's own currency-safety
                    logic exists to prevent. */}
                <p className="text-xs text-zinc-400 mt-1 mb-3">
                  يدعم أعمدة: الباركود، اسم المنتج، التصنيف، الوحدة، معامل التحويل، السعر، العملة (SYP أو USD، اختياري)، رقم الدفعة، الكمية، سعر التكلفة لكل وحدة أساسية، تاريخ الانتهاء (YYYY-MM-DD).
                </p>
                {/* [v4.4, Sections 10.2 + T4g] The two clarifications the
                    spec's T3d acceptance criteria call for, stated plainly
                    next to the upload field and mirrored in the downloadable
                    template's header row: the batch-number column carries a
                    SUFFIX ONLY (the date is added automatically), and the
                    cost column is ALWAYS SYP per the product's BASE unit.
                    Both are required for any row that creates a new batch.
                    [Batch cost entry] The cost rule is spelled out in full
                    below — it is the per-base-unit price, NEVER a total paid
                    for a quantity: the two screens where a merchant types a
                    total and the system derives the per-base figure are the
                    single-batch and multi-product receipt forms, not this
                    bulk, non-interactive file path. */}
                <details className="mt-1 mb-3 w-full text-right">
                  <summary className="cursor-pointer text-xs font-semibold text-amber-700 dark:text-amber-400">
                    ملاحظات مهمة حول رقم الدفعة وسعر التكلفة
                  </summary>
                  <div className="mt-2 space-y-1">
                    <p className="text-[11px] leading-5 text-amber-700 dark:text-amber-400">
                      عمود <span className="font-semibold">&quot;رقم الدفعة&quot;</span> هو{" "}
                      <span className="font-semibold">اللاحقة فقط</span> — اكتب INV4471، وليس
                      2026-09-27-INV4471؛ فتاريخ اليوم يُضاف تلقائياً عند الاستيراد. تركه فارغاً
                      يُرفض السطر.
                    </p>
                    <p className="text-[11px] leading-5 text-amber-700 dark:text-amber-400">
                      عمود <span className="font-semibold">&quot;سعر التكلفة لكل وحدة أساسية&quot;</span>{" "}
                      (costPricePerBaseUnit) مطلوب لكل سطر يُنشئ دفعة جديدة، وهو{" "}
                      <span className="font-semibold">دائماً</span> بالليرة السورية و{" "}
                      <span className="font-semibold">دائماً لكل وحدة أساسية واحدة</span> — لا يتأثر
                      بعمود العملة ولا بمعامل التحويل في السطر. الاستيراد الجماعي يتم على شكل دفعات
                      (بدون إدخال كمية وإجمالي معاً)، لذلك يُكتب هنا سعر الوحدة الأساسية مباشرة —
                      بخلاف شاشة إضافة الدفعة وشاشة استلام البضاعة، حيثُ يُدخل الإجمالي المدفوع
                      وتُحسب تكلفة الوحدة الأساسية تلقائياً.
                    </p>
                    {/* [v4.7] The TOTAL this file's rows pay — the actual
                      runtime behavior, with a concrete example: the CSV
                      quantity (initialQuantity) is converted to BASE units
                      first, then multiplied by the per-base-unit cost with one
                      Decimal multiply, rounded once to 4 decimals, and stored
                      verbatim in the receipt's totalCostSYP. */}
                    <p className="text-[11px] leading-5 text-amber-700 dark:text-amber-400">
                      <span className="font-semibold">إجمالي ما دُفع لكل دفعة</span> (totalCostSYP)
                      يُحسب من الملف تلقائياً: سعر الوحدة الأساسية × الكمية بالوحدات الأساسية، بضربة
                      واحدة تُقرَّب إلى ٤ منازل عشرية. مثال: سطر فيه{" "}
                      <span className="font-semibold">15 كرتونة</span> ومعامل تحويل{" "}
                      <span className="font-semibold">24</span> وسعر تكلفة{" "}
                      <span className="font-semibold">2500</span> ل.س للوحدة الأساسية ← 15 × 24 =
                      <span className="font-semibold"> 360 وحدة أساسية</span>، والإجمالي المدفوع =
                      2500 × 360 = <span className="font-semibold">900000 ل.س</span>.
                    </p>
                  </div>
                </details>
                {/* [v4.7] File-level receiving date + optional supplier for the
                    ONE receipt this import file creates (purchaseDate is NOT a
                    per-row column). Defaults/bounds come from GET
                    /api/receipts/defaults — the device clock is never
                    consulted; while defaults are unavailable the picker stays
                    disabled and committing stays disabled (no fallback). */}
                <div className="mt-1 mb-3 grid w-full gap-3 sm:grid-cols-2 text-right">
                  <div className="space-y-1">
                    <label
                      htmlFor="csv-purchase-date"
                      className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400"
                    >
                      تاريخ الشراء (يوم الاستلام) — لإيصال واحد للملف بأكمله *
                    </label>
                    <input
                      id="csv-purchase-date"
                      type="date"
                      dir="ltr"
                      value={purchaseDate}
                      min={receivingDefaults?.minDate}
                      max={receivingDefaults?.businessDate}
                      onChange={(e) => setPurchaseDate(e.target.value)}
                      disabled={!receivingDefaults}
                      required
                      className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm disabled:opacity-60"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="csv-supplier"
                      className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400"
                    >
                      المورّد (اختياري)
                    </label>
                    <input
                      id="csv-supplier"
                      type="text"
                      maxLength={120}
                      placeholder="مثال: مورد الشام"
                      value={supplierName}
                      onChange={(e) => setSupplierName(e.target.value)}
                      className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm"
                    />
                  </div>
                  {!receivingDefaults && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 sm:col-span-2">
                      تعذّر تحميل تاريخ الاستلام من الخادم — أعد فتح النافذة للمحاولة مجدداً (لا يُستخدم تاريخ الجهاز أبداً).
                    </p>
                  )}
                </div>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleFileChange}
                  className="text-xs text-zinc-500 file:ml-4 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100 cursor-pointer"
                />
                {/* [v4.4, Section 10.2] The downloadable template — see
                    handleDownloadTemplate() for the two rules it states. */}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadTemplate}
                  className="mt-3 gap-1.5 text-xs"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span>تحميل قالب CSV جاهز</span>
                </Button>
                {file && (
                  <p className="text-[11px] text-zinc-500 mt-2">
                    الملف المحدد: <span className="font-medium">{file.name}</span>
                  </p>
                )}
              </div>

              {file && !preview && (
                <Button
                  type="button"
                  onClick={handleUploadAndPreview}
                  disabled={loadingPreview}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white gap-2"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingPreview ? "animate-spin" : ""}`} />
                  <span>{loadingPreview ? "جاري فحص وتحليل الملف..." : "معاينة ملف CSV والتحقق من الأخطاء"}</span>
                </Button>
              )}

              {preview && (
                <div className="min-w-0 space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                    <div className="p-3 bg-zinc-100 dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-800">
                      <p className="text-xs text-zinc-500">إجمالي الأسطر</p>
                      <p className="text-lg font-bold text-zinc-900 dark:text-zinc-100">{preview.summary.totalRows}</p>
                    </div>
                    <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-lg border border-emerald-200 dark:border-emerald-900/50">
                      <p className="text-xs text-emerald-600 dark:text-emerald-400">منتجات جديدة</p>
                      <p className="text-lg font-bold text-emerald-700 dark:text-emerald-300">{preview.summary.newProductsCount}</p>
                    </div>
                    <div className="p-3 bg-blue-50 dark:bg-blue-950/30 rounded-lg border border-blue-200 dark:border-blue-900/50">
                      <p className="text-xs text-blue-600 dark:text-blue-400">تحديث الأسعار</p>
                      <p className="text-lg font-bold text-blue-700 dark:text-blue-300">{preview.summary.priceUpdatesCount}</p>
                    </div>
                    <div className="p-3 bg-red-50 dark:bg-red-950/30 rounded-lg border border-red-200 dark:border-red-900/50">
                      <p className="text-xs text-red-600 dark:text-red-400">أسطر مرفوضة</p>
                      <p className="text-lg font-bold text-red-700 dark:text-red-300">{preview.summary.rejectedRowsCount}</p>
                    </div>
                  </div>

                  {preview.summary.rejectedRowsCount > 0 && (
                    <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        يوجد {preview.summary.rejectedRowsCount} سطر مرفوض لن يتم استيراده. راجع تبويب
                        &quot;المرفوضة&quot; أدناه، وبإمكانك المتابعة باستيراد باقي الأسطر الصالحة.
                      </span>
                    </div>
                  )}

                  <Tabs
                    defaultValue={preview.summary.rejectedRowsCount > 0 ? "rejected" : "new"}
                    dir="rtl"
                    className="w-full min-w-0"
                  >
                    <TabsList className="w-full grid grid-cols-3">
                      <TabsTrigger value="rejected" className="text-xs gap-1">
                        <XCircle className="w-3.5 h-3.5 text-red-500" />
                        <span>المرفوضة ({preview.summary.rejectedRowsCount})</span>
                      </TabsTrigger>
                      <TabsTrigger value="new" className="text-xs gap-1">
                        <CheckCircle className="w-3.5 h-3.5 text-emerald-500" />
                        <span>الجديدة ({preview.summary.newProductsCount})</span>
                      </TabsTrigger>
                      <TabsTrigger value="prices" className="text-xs gap-1">
                        <RefreshCw className="w-3.5 h-3.5 text-blue-500" />
                        <span>تحديث السعر ({preview.summary.priceUpdatesCount})</span>
                      </TabsTrigger>
                    </TabsList>

                    <TabsContent value="rejected" className="mt-3">
                      {preview.rejectedRows.length === 0 ? (
                        <p className="text-xs text-zinc-400 text-center py-6">لا توجد أسطر مرفوضة. كل الأسطر صالحة للاستيراد.</p>
                      ) : (
                        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                          {preview.rejectedRows.map((row, idx) => (
                            <div
                              key={`${row.lineNumber}-${idx}`}
                              className="p-2.5 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/50 rounded-lg text-xs"
                            >
                              <p className="font-semibold text-red-700 dark:text-red-400">
                                السطر {row.lineNumber}
                              </p>
                              <p className="text-red-600 dark:text-red-400 mt-0.5 break-words">
                                {/* The card title already shows the line number. */}
                                {row.reason.replace(new RegExp(`^السطر ${row.lineNumber}:\\s*`), "")}
                              </p>
                              {row.rowContent && (
                                <p className="text-zinc-400 mt-1 font-mono text-[10px] line-clamp-2 break-all" title={row.rowContent}>
                                  {row.rowContent}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </TabsContent>

                    <TabsContent value="new" className="mt-3">
                      {preview.newProducts.length === 0 ? (
                        <p className="text-xs text-zinc-400 text-center py-6">لا توجد منتجات جديدة في هذا الملف.</p>
                      ) : (
                        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                          {preview.newProducts.map((row) => (
                            <div
                              key={row.lineNumber}
                              className="p-2.5 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/50 rounded-lg flex items-center justify-between gap-3 text-xs"
                            >
                              <div>
                                <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                                  السطر {row.lineNumber}: {row.name}
                                </p>
                                <p className="text-zinc-500 mt-0.5">
                                  {row.unitName} · معامل {row.conversionFactor}
                                  {barcodeLabel(row)
                                    ? ` · باركود ${barcodeLabel(row)}`
                                    : " · بدون باركود"}
                                  {(row.initialQuantity ?? row.quantity) != null
                                    ? ` · كمية أولية ${row.initialQuantity ?? row.quantity}`
                                    : ""}
                                  {row.expiryDate ? ` · ينتهي ${row.expiryDate}` : ""}
                                </p>
                                <p className="text-zinc-500 mt-0.5">
                                  {row.initialBatchNumber
                                    ? `رقم الدفعة: ${row.initialBatchNumber} (يُسبق بتاريخ الاستيراد)`
                                    : "بدون رقم دفعة"}
                                  {row.costPrice ? ` · التكلفة للوحدة الأساسية: ${formatMoney(row.costPrice, "SYP")} ل.س` : ""}
                                </p>
                              </div>
                              {/* [FIX] priceUSD → priceWholesale, rendered
                                  via the shared money formatter in whichever
                                  currency this row actually specified
                                  (defaulting to SYP, matching the schema's
                                  own default) — never a hardcoded "$". */}
                              <div className="font-mono font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
                                {formatMoney(row.priceWholesale, row.pricingCurrency ?? "SYP")}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </TabsContent>

                    <TabsContent value="prices" className="mt-3">
                      {preview.priceUpdates.length === 0 ? (
                        <p className="text-xs text-zinc-400 text-center py-6">لا توجد تحديثات أسعار في هذا الملف.</p>
                      ) : (
                        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                          {preview.priceUpdates.map((row) => (
                            <div
                              key={row.lineNumber}
                              className="p-2.5 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900/50 rounded-lg flex items-center justify-between gap-3 text-xs"
                            >
                              <div>
                                <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                                  السطر {row.lineNumber}: {row.productName}
                                </p>
                                <p className="text-zinc-500 mt-0.5">
                                  {row.unitName} · باركود {row.barcode}
                                </p>
                              </div>
                              {/* [FIX] currentPriceUSD/newPriceUSD →
                                  currentPriceWholesale/newPriceWholesale,
                                  formatted in the unit's actual
                                  pricingCurrency (always present on this
                                  row per csv-parser.ts's currency-safety
                                  fix — never assumed/hardcoded). */}
                              <div className="text-left font-mono text-xs shrink-0">
                                <span className="text-zinc-400 line-through">
                                  {formatMoney(row.currentPriceWholesale, row.pricingCurrency)}
                                </span>
                                <span className="mx-1 text-zinc-400">→</span>
                                <span className="font-bold text-blue-700 dark:text-blue-400">
                                  {formatMoney(row.newPriceWholesale, row.pricingCurrency)}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </TabsContent>
                  </Tabs>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={resetToFilePicker}
                      className="text-xs"
                    >
                      اختيار ملف آخر
                    </Button>

                    <Badge variant="outline" className="text-[11px] text-zinc-500">
                      سيتم استيراد {preview.summary.newProductsCount + preview.summary.priceUpdatesCount} من أصل {preview.summary.totalRows} سطر
                    </Badge>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0" dir="rtl">
          <Button type="button" variant="outline" onClick={() => handleClose(false)}>
            {hasPartialFailure ? "تم" : "إلغاء"}
          </Button>
          {!hasPartialFailure && (
            <Button
              type="button"
              onClick={handleCommitImport}
              disabled={!canCommit || loadingCommit}
              className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2"
            >
              <CheckCircle className="w-4 h-4" />
              <span>{loadingCommit ? "جاري تنفيذ الاستيراد..." : "تأكيد الاستيراد وحفظ البيانات"}</span>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}