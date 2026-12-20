"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { api } from "@/lib/api";
import { toast } from "sonner";
import {
  FileSpreadsheet,
  Download,
  FileText,
  Archive,
  AlertTriangle,
  CheckCircle2,
  Building2,
  Layers,
  Search,
  RefreshCw,
  ShieldCheck,
  Plus,
} from "lucide-react";

type TabId = "dashboard" | "categories" | "hsn" | "settings";
type RegisterSubTab =
  | "sales"
  | "tax_invoices"
  | "bills_of_supply"
  | "items"
  | "credit_notes"
  | "hsn_summary"
  | "state_summary"
  | "rate_summary"
  | "cod"
  | "refunds"
  | "exceptions"
  | "gst_return";

function formatInr(n: number | undefined | null): string {
  const num = Number(n) || 0;
  return `₹${num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDateIst(d?: string | Date): string {
  if (!d) return "-";
  return new Date(d).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default function AdminGstAccountingPage() {
  const [activeTab, setActiveTab] = useState<TabId>("dashboard");
  const [registerTab, setRegisterTab] = useState<RegisterSubTab>("sales");

  // Period & Filters
  const [preset, setPreset] = useState<string>("current_month");
  const [financialYear, setFinancialYear] = useState<string>("2026-27");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [docTypeFilter, setDocTypeFilter] = useState<string>("");
  const [stateFilter, setStateFilter] = useState<string>("");

  const [loading, setLoading] = useState<boolean>(true);
  const [dataset, setDataset] = useState<any>(null);
  const [states, setStates] = useState<Array<{ code: string; name: string; usesUtgst: boolean }>>([]);

  // GST Settings state
  const [gstSettings, setGstSettings] = useState<any>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Category Tax state
  const [catSummary, setCatSummary] = useState<any>(null);
  const [editingCat, setEditingCat] = useState<any>(null);
  const [catImpactPreview, setCatImpactPreview] = useState<any>(null);
  const [catForm, setCatForm] = useState<any>({
    inheritanceMode: "OVERRIDE",
    hsnCode: "",
    hsnDescription: "",
    gstClassification: "TAXABLE",
    calculationType: "VALUE_BASED_SLAB",
    fixedGstRate: 5,
    slabRules: [
      { minUnitValue: 0, maxUnitValue: 2500, gstRate: 5 },
      { minUnitValue: 2500.01, maxUnitValue: null, gstRate: 18 },
    ],
    uqc: "PCS",
    confirmationStatus: "CONFIRMED",
    sourceReference: "Notification No. 9/2025-Central Tax (Rate) w.e.f. 22-09-2025",
    notes: "",
  });

  // HSN Master search state
  const [hsnQuery, setHsnQuery] = useState("");
  const [hsnChapter, setHsnChapter] = useState("");
  const [hsnResults, setHsnResults] = useState<any[]>([]);
  const [hsnDropdownResults, setHsnDropdownResults] = useState<any[]>([]);
  const [newHsn, setNewHsn] = useState({ code: "", description: "", defaultUqc: "PCS", officialNotes: "" });

  const queryParams = useMemo(() => {
    const p = new URLSearchParams();
    p.set("preset", preset);
    if (preset === "financial_year") p.set("financialYear", financialYear);
    if (preset === "custom" && startDate && endDate) {
      p.set("startDate", startDate);
      p.set("endDate", endDate);
    }
    if (docTypeFilter) p.set("documentType", docTypeFilter);
    if (stateFilter) p.set("stateCode", stateFilter);
    return p.toString();
  }, [preset, financialYear, startDate, endDate, docTypeFilter, stateFilter]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const [dashRes, statesRes] = await Promise.all([
        api.get(`/admin/gst/dashboard?${queryParams}`),
        api.get("/admin/gst/states"),
      ]);
      setDataset(dashRes.data.data);
      setStates(statesRes.data.data || []);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to load GST accounting dashboard");
    } finally {
      setLoading(false);
    }
  }, [queryParams]);

  const loadSettings = useCallback(async () => {
    try {
      const res = await api.get("/admin/gst/settings");
      setGstSettings(res.data.data);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to load GST settings");
    }
  }, []);

  const loadCategories = useCallback(async () => {
    try {
      const res = await api.get("/admin/gst/categories/summary");
      setCatSummary(res.data.data);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to load category tax summary");
    }
  }, []);

  const loadHsn = useCallback(async (q = hsnQuery, ch = hsnChapter) => {
    try {
      const p = new URLSearchParams();
      if (q) p.set("q", q);
      if (ch) p.set("chapter", ch);
      p.set("limit", "50");
      const res = await api.get(`/admin/gst/hsn?${p.toString()}`);
      setHsnResults(res.data.data || []);
    } catch {
      toast.error("Failed to search HSN directory");
    }
  }, [hsnQuery, hsnChapter]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (activeTab === "settings" && !gstSettings) loadSettings();
    if (activeTab === "categories") loadCategories();
    if (activeTab === "hsn") loadHsn();
  }, [activeTab, gstSettings, loadSettings, loadCategories, loadHsn]);

  const handleDownload = async (endpoint: string, fallbackFilename: string) => {
    try {
      const res = await api.get(`${endpoint}?${queryParams}`, { responseType: "blob" });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement("a");
      a.href = url;
      const cd = res.headers["content-disposition"];
      const match = cd && /filename="([^"]+)"/.exec(cd);
      a.download = match ? match[1] : fallbackFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Export failed");
    }
  };

  const handleSaveGstSettings = async () => {
    if (!gstSettings) return;
    setSavingSettings(true);
    try {
      const res = await api.put("/admin/gst/settings", gstSettings);
      setGstSettings(res.data.data);
      toast.success("GST & Billing configuration saved and versioned");
      loadDashboard();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to save GST settings");
    } finally {
      setSavingSettings(false);
    }
  };

  const openCategoryEditor = async (cat: any) => {
    setEditingCat(cat);
    setCatImpactPreview(null);
    const own = cat.ownGstTaxConfig;
    setCatForm({
      inheritanceMode: own?.inheritanceMode || (cat.parentCategory ? "INHERIT" : "OVERRIDE"),
      hsnCode: own?.hsnCode || cat.effectiveTaxConfig?.hsnCode || "",
      hsnDescription: own?.hsnDescription || cat.effectiveTaxConfig?.hsnDescription || "",
      gstClassification: own?.gstClassification || "TAXABLE",
      calculationType: own?.calculationType || "VALUE_BASED_SLAB",
      fixedGstRate: own?.fixedGstRate ?? 5,
      slabRules: own?.slabRules?.length
        ? own.slabRules
        : [
            { minUnitValue: 0, maxUnitValue: 2500, gstRate: 5 },
            { minUnitValue: 2500.01, maxUnitValue: null, gstRate: 18 },
          ],
      uqc: own?.uqc || "PCS",
      confirmationStatus: own?.confirmationStatus || "UNCONFIRMED",
      sourceReference: own?.sourceReference || "Notification No. 9/2025-Central Tax (Rate)",
      notes: own?.notes || "",
    });
    try {
      const [prevRes, hsnRes] = await Promise.all([
        api.post(`/admin/gst/categories/${cat._id}/preview`),
        api.get("/admin/gst/hsn?limit=40"),
      ]);
      setCatImpactPreview(prevRes.data.data);
      setHsnDropdownResults(hsnRes.data.data || []);
    } catch {
      // Non-fatal
    }
  };

  const handleSaveCategoryTax = async () => {
    if (!editingCat) return;
    try {
      await api.put(`/admin/gst/categories/${editingCat._id}/tax-config`, catForm);
      toast.success(`Updated GST configuration for ${editingCat.name}`);
      setEditingCat(null);
      loadCategories();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to save category GST config");
    }
  };

  const handleBulkResetCategory = async (catId: string, catName: string) => {
    try {
      const res = await api.post(`/admin/gst/categories/${catId}/bulk-reset`);
      toast.success(`Reset ${res.data.modifiedCount} products in ${catName} to inherited GST settings`);
      loadCategories();
    } catch {
      toast.error("Failed to reset products");
    }
  };

  const handleCreateCustomHsn = async () => {
    try {
      await api.post("/admin/gst/hsn", newHsn);
      toast.success(`Saved HSN ${newHsn.code}`);
      setNewHsn({ code: "", description: "", defaultUqc: "PCS", officialNotes: "" });
      loadHsn();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to save custom HSN");
    }
  };

  const s = dataset?.summary;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            GST Accounting &amp; Sales Register
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            GST-inclusive reverse tax engine, HSN Master, Category inheritance, and CA-ready statutory exports.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() =>
              handleDownload(
                "/admin/gst/exports/ca-workbook.xlsx",
                `Samrat-Fashion-GST-Accounts-${s?.periodLabel || "export"}.xlsx`
              )
            }
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold transition-colors active:scale-[0.97]"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Download CA Excel Workbook (20 Sheets)
          </button>
          <button
            onClick={() =>
              handleDownload(
                "/admin/gst/exports/accounting-summary.pdf",
                `Samrat-Fashion-Accounting-Summary.pdf`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium transition-colors active:scale-[0.97]"
          >
            <FileText className="w-4 h-4" />
            Summary PDF
          </button>
          <button
            onClick={() =>
              handleDownload(
                "/admin/gst/exports/bulk-invoices.zip",
                `Samrat-Fashion-Invoices.zip`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium transition-colors active:scale-[0.97]"
          >
            <Archive className="w-4 h-4" />
            Bulk PDFs ZIP
          </button>
        </div>
      </div>

      {/* Registration Status Banner */}
      {s && (
        <div
          className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-sm ${
            s.confirmedByOwnerOrCA
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-amber-50 border-amber-200 text-amber-900"
          }`}
        >
          <div className="flex items-center gap-2.5">
            {s.confirmedByOwnerOrCA ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            )}
            <span>
              <strong>Mode:</strong> {s.registrationMode} ·{" "}
              <strong>Legal Entity:</strong> {s.legalBusinessName || "Not Configured"} ·{" "}
              <strong>GSTIN:</strong> {s.supplierGstin || "Not Set"} ·{" "}
              {s.confirmedByOwnerOrCA ? "Owner/CA Confirmed" : "Pending Owner/CA Confirmation"}
            </span>
          </div>
          <button
            onClick={() => setActiveTab("settings")}
            className="text-xs font-semibold underline hover:no-underline shrink-0"
          >
            Configure GST &amp; Billing →
          </button>
        </div>
      )}

      {/* Primary Tabs */}
      <div className="border-b border-slate-200 flex gap-6 overflow-x-auto">
        {[
          { id: "dashboard", label: "Dashboard & Registers", icon: FileSpreadsheet },
          { id: "categories", label: "Category & Product Tax Inheritance", icon: Layers },
          { id: "hsn", label: "HSN Master Directory", icon: Search },
          { id: "settings", label: "GST & Billing Configuration", icon: Building2 },
        ].map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id as TabId)}
              className={`pb-3 text-sm font-medium inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? "border-slate-900 text-slate-900"
                  : "border-transparent text-slate-500 hover:text-slate-700"
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: DASHBOARD & REGISTERS */}
      {activeTab === "dashboard" && (
        <div className="space-y-6">
          {/* Filters */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Period</label>
              <select
                value={preset}
                onChange={(e) => setPreset(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="current_month">Current Month</option>
                <option value="previous_month">Previous Month</option>
                <option value="current_quarter">Current Quarter</option>
                <option value="previous_quarter">Previous Quarter</option>
                <option value="financial_year">Financial Year</option>
                <option value="custom">Custom Range</option>
              </select>
            </div>
            {preset === "financial_year" && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">FY</label>
                <input
                  value={financialYear}
                  onChange={(e) => setFinancialYear(e.target.value)}
                  placeholder="2026-27"
                  className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg w-28"
                />
              </div>
            )}
            {preset === "custom" && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Start Date</label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">End Date</label>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Doc Type</label>
              <select
                value={docTypeFilter}
                onChange={(e) => setDocTypeFilter(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">All Documents</option>
                <option value="TAX_INVOICE">Tax Invoice</option>
                <option value="BILL_OF_SUPPLY">Bill of Supply</option>
                <option value="COMMERCIAL_BILL">Commercial Bill</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Place of Supply</label>
              <select
                value={stateFilter}
                onChange={(e) => setStateFilter(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">All States</option>
                {states.map((st) => (
                  <option key={st.code} value={st.code}>
                    {st.code} — {st.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              onClick={loadDashboard}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 active:scale-[0.97]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <div className="ml-auto flex gap-2">
              <button
                onClick={() => handleDownload("/admin/gst/exports/focused/sales-register.xlsx", "Sales-Register.xlsx")}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                <Download className="w-3.5 h-3.5" /> Sales XLSX
              </button>
              <button
                onClick={() => handleDownload("/admin/gst/exports/focused/hsn-summary.xlsx", "HSN-Summary.xlsx")}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                <Download className="w-3.5 h-3.5" /> HSN XLSX
              </button>
              <button
                onClick={() => handleDownload("/admin/gst/exports/sales-register.csv", "Sales-Register.csv")}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                <Download className="w-3.5 h-3.5" /> CSV
              </button>
            </div>
          </div>

          {loading ? (
            <div className="p-12 text-center text-sm text-slate-500">Loading accounting registers...</div>
          ) : s ? (
            <>
              {/* KPI Grid */}
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
                {[
                  { label: "Issued Docs", val: String(s.issuedDocumentCount) },
                  {
                    label: "Net Taxable Sales",
                    val: formatInr(s.taxableSales),
                    sub:
                      typeof s.grossTaxableSales === "number" && s.grossTaxableSales !== s.taxableSales
                        ? `Gross: ${formatInr(s.grossTaxableSales)}`
                        : undefined,
                  },
                  { label: "Net CGST + SGST/UTGST", val: formatInr(s.cgst + s.sgst + s.utgst) },
                  { label: "Net IGST", val: formatInr(s.igst) },
                  {
                    label: "Net Total GST",
                    val: formatInr(s.totalGst),
                    sub:
                      typeof s.grossTotalGst === "number" && s.grossTotalGst !== s.totalGst
                        ? `Gross: ${formatInr(s.grossTotalGst)}`
                        : undefined,
                  },
                  { label: "Net Accounting Sales", val: formatInr(s.netAccountingSales) },
                  {
                    label: (s.commercialCreditNoteAdjustments ?? 0) > 0
                      ? `Commercial Bills (0% GST, Net; Gross ${formatInr(s.commercialBillAmount ?? 0)} − ${formatInr(s.commercialCreditNoteAdjustments ?? 0)} CN)`
                      : "Commercial Bills (0% GST)",
                    val: formatInr(s.netCommercialBillAmount ?? s.commercialBillAmount ?? s.unverifiedHistoricalSales ?? 0),
                  },
                  { label: "Online Collections", val: formatInr(s.onlineCollections) },
                  { label: "Offline Cash", val: formatInr(s.offlineCashCollections) },
                  { label: "COD Outstanding", val: formatInr(s.codOutstanding) },
                  { label: "Credit Note Adj.", val: formatInr(s.creditNoteAdjustments) },
                  { label: "Refunds Pending", val: formatInr(s.refundsPending) },
                  { label: "Data Exceptions", val: String(s.reconciliationExceptionCount) },
                ].map((k) => (
                  <div key={k.label} className="bg-white border border-slate-200 rounded-xl p-3.5">
                    <div className="text-xs text-slate-500">{k.label}</div>
                    <div className="text-lg font-bold text-slate-900 mt-1 tabular-nums">{k.val}</div>
                    {k.sub && <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">{k.sub}</div>}
                  </div>
                ))}
              </div>

              {/* Register Sub-Tabs */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="border-b border-slate-200 px-4 pt-3 flex gap-4 overflow-x-auto">
                  {[
                    { id: "sales", label: `Sales Register (${dataset.invoices.length})` },
                    { id: "tax_invoices", label: `Tax Invoices (${dataset.taxInvoices.length})` },
                    { id: "bills_of_supply", label: `Bills of Supply (${dataset.billsOfSupply.length})` },
                    { id: "items", label: `Item-wise (${dataset.itemWiseRows.length})` },
                    { id: "credit_notes", label: `Credit/Debit Notes (${dataset.creditNotes.length + dataset.debitNotes.length})` },
                    { id: "hsn_summary", label: `HSN Summary (${dataset.hsnSummary.length})` },
                    { id: "state_summary", label: `State Summary (${dataset.stateSummary.length})` },
                    { id: "rate_summary", label: `Rate Summary (${dataset.rateSummary.length})` },
                    { id: "cod", label: `COD Register (${dataset.codOrders.length})` },
                    { id: "refunds", label: `Refunds (${dataset.refunds.length})` },
                    { id: "exceptions", label: `Exceptions (${dataset.exceptions.length})` },
                    { id: "gst_return", label: "GST Return Working" },
                  ].map((rt) => (
                    <button
                      key={rt.id}
                      onClick={() => setRegisterTab(rt.id as RegisterSubTab)}
                      className={`pb-2.5 text-xs font-semibold border-b-2 whitespace-nowrap ${
                        registerTab === rt.id
                          ? "border-slate-900 text-slate-900"
                          : "border-transparent text-slate-500 hover:text-slate-700"
                      }`}
                    >
                      {rt.label}
                    </button>
                  ))}
                </div>

                <div className="p-4 overflow-x-auto">
                  {(registerTab === "sales" || registerTab === "tax_invoices" || registerTab === "bills_of_supply" || registerTab === "cod") && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">Doc No.</th>
                          <th className="p-2.5">Type</th>
                          <th className="p-2.5">Date</th>
                          <th className="p-2.5">Customer</th>
                          <th className="p-2.5">POS</th>
                          <th className="p-2.5 text-right">Taxable</th>
                          <th className="p-2.5 text-right">CGST</th>
                          <th className="p-2.5 text-right">SGST/UT</th>
                          <th className="p-2.5 text-right">IGST</th>
                          <th className="p-2.5 text-right">Total</th>
                          <th className="p-2.5">Payment</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(registerTab === "sales"
                          ? dataset.invoices
                          : registerTab === "tax_invoices"
                          ? dataset.taxInvoices
                          : registerTab === "bills_of_supply"
                          ? dataset.billsOfSupply
                          : dataset.codOrders
                        ).map((inv: any) => (
                          <tr key={inv._id} className="hover:bg-slate-50">
                            <td className="p-2.5 font-mono font-semibold text-slate-900">{inv.invoiceNumber}</td>
                            <td className="p-2.5">{inv.documentType || "COMMERCIAL_BILL"}</td>
                            <td className="p-2.5">{formatDateIst(inv.issuedAt)}</td>
                            <td className="p-2.5">{inv.customerSnapshot?.name}</td>
                            <td className="p-2.5">
                              {inv.placeOfSupply} {inv.placeOfSupplyStateCode ? `(${inv.placeOfSupplyStateCode})` : ""}
                            </td>
                            <td className="p-2.5 text-right tabular-nums">
                              {formatInr(inv.taxBreakup?.taxableValue ?? inv.total - (inv.tax || 0))}
                            </td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(inv.taxBreakup?.cgst || 0)}</td>
                            <td className="p-2.5 text-right tabular-nums">
                              {formatInr((inv.taxBreakup?.sgst || 0) + (inv.taxBreakup?.utgst || 0))}
                            </td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(inv.taxBreakup?.igst || 0)}</td>
                            <td className="p-2.5 text-right font-semibold tabular-nums">{formatInr(inv.total)}</td>
                            <td className="p-2.5">
                              {inv.paymentSnapshot?.method || "N/A"} ({inv.paymentSnapshot?.status})
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "items" && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">Doc No.</th>
                          <th className="p-2.5">Product / SKU</th>
                          <th className="p-2.5">HSN</th>
                          <th className="p-2.5">UQC</th>
                          <th className="p-2.5 text-right">Qty</th>
                          <th className="p-2.5 text-right">Taxable</th>
                          <th className="p-2.5 text-right">GST %</th>
                          <th className="p-2.5 text-right">Total GST</th>
                          <th className="p-2.5 text-right">Supply Val</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dataset.itemWiseRows.map((it: any, idx: number) => (
                          <tr key={idx} className="hover:bg-slate-50">
                            <td className="p-2.5 font-mono">{it.invoiceNumber}</td>
                            <td className="p-2.5">{it.productName} {it.sku ? `(${it.sku})` : ""}</td>
                            <td className="p-2.5 font-mono">{it.hsnCode || "-"}</td>
                            <td className="p-2.5">{it.uqc}</td>
                            <td className="p-2.5 text-right tabular-nums">{it.quantity}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(it.taxableValue)}</td>
                            <td className="p-2.5 text-right tabular-nums">{it.gstRate}%</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(it.totalGst)}</td>
                            <td className="p-2.5 text-right font-semibold tabular-nums">{formatInr(it.supplyValue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "hsn_summary" && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">HSN</th>
                          <th className="p-2.5">UQC</th>
                          <th className="p-2.5">Segment</th>
                          <th className="p-2.5 text-right">Rate %</th>
                          <th className="p-2.5 text-right">Qty</th>
                          <th className="p-2.5 text-right">Taxable</th>
                          <th className="p-2.5 text-right">Total GST</th>
                          <th className="p-2.5 text-right">Total Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dataset.hsnSummary.map((h: any, idx: number) => (
                          <tr key={idx}>
                            <td className="p-2.5 font-mono font-semibold">{h.hsnCode}</td>
                            <td className="p-2.5">{h.uqc}</td>
                            <td className="p-2.5">{h.segment}</td>
                            <td className="p-2.5 text-right tabular-nums">{h.gstRate}%</td>
                            <td className="p-2.5 text-right tabular-nums">{h.totalQuantity}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(h.taxableValue)}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(h.totalGst)}</td>
                            <td className="p-2.5 text-right font-semibold tabular-nums">{formatInr(h.totalValue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "state_summary" && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">Code</th>
                          <th className="p-2.5">State</th>
                          <th className="p-2.5">Type</th>
                          <th className="p-2.5 text-right">Docs</th>
                          <th className="p-2.5 text-right">Taxable</th>
                          <th className="p-2.5 text-right">Total GST</th>
                          <th className="p-2.5 text-right">Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dataset.stateSummary.map((st: any, idx: number) => (
                          <tr key={idx}>
                            <td className="p-2.5 font-mono">{st.stateCode || "-"}</td>
                            <td className="p-2.5">{st.stateName}</td>
                            <td className="p-2.5">{st.supplyType}</td>
                            <td className="p-2.5 text-right tabular-nums">{st.invoiceCount}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(st.taxableValue)}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(st.totalGst)}</td>
                            <td className="p-2.5 text-right font-semibold tabular-nums">{formatInr(st.invoiceTotal)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "rate_summary" && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">GST Rate</th>
                          <th className="p-2.5 text-right">Units</th>
                          <th className="p-2.5 text-right">Taxable Value</th>
                          <th className="p-2.5 text-right">CGST</th>
                          <th className="p-2.5 text-right">SGST/UTGST</th>
                          <th className="p-2.5 text-right">IGST</th>
                          <th className="p-2.5 text-right">Gross Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dataset.rateSummary.map((r: any) => (
                          <tr key={r.gstRate}>
                            <td className="p-2.5 font-semibold">{r.gstRate}%</td>
                            <td className="p-2.5 text-right tabular-nums">{r.itemCount}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(r.taxableValue)}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(r.cgst)}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(r.sgst + r.utgst)}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(r.igst)}</td>
                            <td className="p-2.5 text-right font-semibold tabular-nums">{formatInr(r.grossValue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "credit_notes" && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">Note No.</th>
                          <th className="p-2.5">Type</th>
                          <th className="p-2.5">Orig. Invoice</th>
                          <th className="p-2.5">Date</th>
                          <th className="p-2.5">GST Eligible</th>
                          <th className="p-2.5 text-right">Tax Adj.</th>
                          <th className="p-2.5 text-right">Total Adj.</th>
                          <th className="p-2.5">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {[...dataset.creditNotes, ...dataset.debitNotes].map((cn: any) => (
                          <tr key={cn._id}>
                            <td className="p-2.5 font-mono font-semibold">{cn.creditNoteNumber}</td>
                            <td className="p-2.5">{cn.documentType || "CREDIT_NOTE"}</td>
                            <td className="p-2.5 font-mono">{cn.invoiceNumber}</td>
                            <td className="p-2.5">{formatDateIst(cn.issuedAt)}</td>
                            <td className="p-2.5">{cn.gstAdjustmentEligible ? "YES" : "NO"}</td>
                            <td className="p-2.5 text-right tabular-nums">{formatInr(cn.taxRefunded)}</td>
                            <td className="p-2.5 text-right font-semibold tabular-nums">{formatInr(cn.totalRefundAmount)}</td>
                            <td className="p-2.5">{cn.reason || "-"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "refunds" && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">Date</th>
                          <th className="p-2.5">Mode</th>
                          <th className="p-2.5">Status</th>
                          <th className="p-2.5">Settlement</th>
                          <th className="p-2.5 text-right">Amount</th>
                          <th className="p-2.5">Reference</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dataset.refunds.map((rf: any) => (
                          <tr key={rf._id}>
                            <td className="p-2.5">{formatDateIst(rf.createdAt)}</td>
                            <td className="p-2.5">{rf.refundMode || "RAZORPAY"}</td>
                            <td className="p-2.5">{rf.status}</td>
                            <td className="p-2.5">
                              {rf.status === "FAILED"
                                ? rf.accountingSettlementStatus === "RECONCILIATION_REQUIRED"
                                  ? "RECONCILIATION_REQUIRED"
                                  : "FAILED"
                                : rf.accountingSettlementStatus || "PENDING"}
                            </td>
                            <td className="p-2.5 text-right font-semibold tabular-nums">{formatInr(rf.amount)}</td>
                            <td className="p-2.5 font-mono">{rf.razorpayRefundId || rf.manualReferenceId || "-"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "exceptions" && (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase">
                        <tr>
                          <th className="p-2.5">Severity</th>
                          <th className="p-2.5">Entity</th>
                          <th className="p-2.5">Reference</th>
                          <th className="p-2.5">Issue</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dataset.exceptions.map((ex: any, i: number) => (
                          <tr key={i}>
                            <td className="p-2.5 font-semibold">{ex.severity}</td>
                            <td className="p-2.5">{ex.entity}</td>
                            <td className="p-2.5 font-mono">{ex.ref}</td>
                            <td className="p-2.5">{ex.issue}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {registerTab === "gst_return" && (
                    <div className="space-y-3 text-sm">
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                        {dataset.statutoryDisclaimer}
                      </div>
                      {s.registrationMode === "COMPOSITION" ? (
                        <div className="p-4 border border-slate-200 rounded-lg space-y-2">
                          <h3 className="font-semibold text-slate-900">CMP-08 / GSTR-4 Sales-Side Working</h3>
                          <p className="text-xs text-slate-600">
                            Composition Turnover: <strong className="tabular-nums">{formatInr(s.compositionTurnoverWorking)}</strong> ·{" "}
                            Estimated Composition Liability: <strong className="tabular-nums">{formatInr(s.compositionLiabilityWorking)}</strong>
                          </p>
                        </div>
                      ) : (
                        <div className="p-4 border border-slate-200 rounded-lg space-y-2">
                          <h3 className="font-semibold text-slate-900">GSTR-1 &amp; GSTR-3B Outward Supply Working (Net of Credit Notes)</h3>
                          <p className="text-xs text-slate-600">
                            Net Taxable Value: <strong className="tabular-nums">{formatInr(s.taxableSales)}</strong> ·{" "}
                            Net CGST: <strong className="tabular-nums">{formatInr(s.cgst)}</strong> ·{" "}
                            Net SGST/UTGST: <strong className="tabular-nums">{formatInr(s.sgst + s.utgst)}</strong> ·{" "}
                            Net IGST: <strong className="tabular-nums">{formatInr(s.igst)}</strong>
                          </p>
                          {dataset?.returnWorking && (
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              B2B Net Taxable: {formatInr(dataset.returnWorking.b2b?.taxableValue || 0)} ·{" "}
                              B2CS Net Taxable: {formatInr(dataset.returnWorking.b2c?.taxableValue || 0)}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* TAB 2: CATEGORY & PRODUCT TAX INHERITANCE */}
      {activeTab === "categories" && catSummary && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-sm text-slate-700">
              Total Products: <strong className="tabular-nums">{catSummary.totalProducts}</strong> ·{" "}
              Unconfigured Products:{" "}
              <strong className={catSummary.unconfiguredProductsCount > 0 ? "text-amber-700 tabular-nums" : "text-emerald-700 tabular-nums"}>
                {catSummary.unconfiguredProductsCount}
              </strong>
            </div>
          </div>

          {catSummary.categories.some((c: any) => !c.effectiveTaxConfig?.isConfigured || !c.effectiveTaxConfig?.isConfirmed) && (
            <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50 text-xs text-amber-900">
              <strong>Unconfigured / Unconfirmed Categories Detected:</strong>{" "}
              {catSummary.categories
                .filter((c: any) => !c.effectiveTaxConfig?.isConfigured || !c.effectiveTaxConfig?.isConfirmed)
                .map((c: any) => c.name)
                .join(", ")}{" "}
              — set and confirm HSN &amp; GST rate before selling products in these categories so orders do not silently fall back to 0% tax.
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase">
                <tr>
                  <th className="p-3">Category</th>
                  <th className="p-3">Effective HSN</th>
                  <th className="p-3">Calculation</th>
                  <th className="p-3">Source</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Inheriting</th>
                  <th className="p-3 text-right">Overrides</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {catSummary.categories.map((c: any) => (
                  <tr key={c._id} className="hover:bg-slate-50">
                    <td className="p-3 font-medium text-slate-900">
                      {c.parentCategory ? "↳ " : ""}
                      {c.name}
                    </td>
                    <td className="p-3 font-mono">{c.effectiveTaxConfig?.hsnCode || "Not Set"}</td>
                    <td className="p-3">
                      {c.effectiveTaxConfig?.isConfigured
                        ? c.effectiveTaxConfig.calculationType === "VALUE_BASED_SLAB"
                          ? "Value-Based Slab"
                          : `Fixed ${c.effectiveTaxConfig.fixedGstRate ?? 0}%`
                        : "-"}
                    </td>
                    <td className="p-3">{c.effectiveTaxConfig?.sourceLevel || "NONE"}</td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          c.effectiveTaxConfig?.isConfirmed
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {c.effectiveTaxConfig?.confirmationStatus || "UNCONFIRMED"}
                      </span>
                    </td>
                    <td className="p-3 text-right tabular-nums">{c.inheritingProductCount}</td>
                    <td className="p-3 text-right tabular-nums">{c.overrideProductCount}</td>
                    <td className="p-3 text-right space-x-2">
                      <button
                        onClick={() => openCategoryEditor(c)}
                        className="px-2.5 py-1 rounded bg-slate-900 text-white hover:bg-slate-800"
                      >
                        Configure
                      </button>
                      {c.overrideProductCount > 0 && (
                        <button
                          onClick={() => handleBulkResetCategory(c._id, c.name)}
                          className="px-2.5 py-1 rounded border border-slate-300 text-slate-700 hover:bg-slate-100"
                        >
                          Reset Overrides
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Category Tax Editor Modal */}
          {editingCat && (
            <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
              <div className="bg-white rounded-2xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
                <h2 className="text-lg font-bold text-slate-900">
                  GST &amp; HSN Configuration — {editingCat.name}
                </h2>
                {catImpactPreview && (
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
                    Impact Preview: <strong>{catImpactPreview.inheritingProductsCount}</strong> inheriting products,{" "}
                    <strong>{catImpactPreview.overriddenProductsCount}</strong> overridden products,{" "}
                    <strong>{catImpactPreview.affectedVariantsCount}</strong> variants.
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Inheritance Mode</label>
                    <select
                      value={catForm.inheritanceMode}
                      onChange={(e) => setCatForm({ ...catForm, inheritanceMode: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    >
                      <option value="OVERRIDE">Explicitly Configure (Override)</option>
                      <option value="INHERIT">Inherit from Parent Category</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Confirmation Status</label>
                    <select
                      value={catForm.confirmationStatus}
                      onChange={(e) => setCatForm({ ...catForm, confirmationStatus: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    >
                      <option value="UNCONFIRMED">Unconfirmed (Draft)</option>
                      <option value="CONFIRMED">Confirmed (Owner/CA Verified)</option>
                    </select>
                  </div>
                </div>

                {catForm.inheritanceMode === "OVERRIDE" && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        HSN Code (Searchable from HSN Master)
                      </label>
                      <select
                        value={catForm.hsnCode}
                        onChange={(e) => {
                          const found = hsnDropdownResults.find((h) => h.code === e.target.value);
                          setCatForm({
                            ...catForm,
                            hsnCode: e.target.value,
                            hsnDescription: found?.description || catForm.hsnDescription,
                            uqc: found?.defaultUqc || catForm.uqc,
                          });
                        }}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                      >
                        <option value="">-- Select HSN from Master --</option>
                        {hsnDropdownResults.map((h) => (
                          <option key={h.code} value={h.code}>
                            {h.code} — {h.description.slice(0, 75)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-3 gap-3 text-sm">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Calculation Type</label>
                        <select
                          value={catForm.calculationType}
                          onChange={(e) => setCatForm({ ...catForm, calculationType: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        >
                          <option value="VALUE_BASED_SLAB">Value-Based Slab</option>
                          <option value="FIXED">Fixed Rate</option>
                        </select>
                      </div>
                      {catForm.calculationType === "FIXED" && (
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">Fixed GST %</label>
                          <input
                            type="number"
                            value={catForm.fixedGstRate}
                            onChange={(e) => setCatForm({ ...catForm, fixedGstRate: Number(e.target.value) })}
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                          />
                        </div>
                      )}
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">UQC</label>
                        <input
                          value={catForm.uqc}
                          onChange={(e) => setCatForm({ ...catForm, uqc: e.target.value.toUpperCase() })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                  </>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    onClick={() => setEditingCat(null)}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveCategoryTax}
                    className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
                  >
                    Save Category GST Config
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: HSN MASTER DIRECTORY */}
      {activeTab === "hsn" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-3 items-end">
            <div className="flex-1 min-w-[220px]">
              <label className="block text-xs font-medium text-slate-600 mb-1">Search HSN / Product / Keyword</label>
              <input
                value={hsnQuery}
                onChange={(e) => setHsnQuery(e.target.value)}
                placeholder="e.g. 6205, shirt, kurta, nehru jacket"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Chapter</label>
              <select
                value={hsnChapter}
                onChange={(e) => setHsnChapter(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">All Chapters</option>
                <option value="61">Ch 61 (Knitted Apparel)</option>
                <option value="62">Ch 62 (Woven Apparel)</option>
                <option value="42">Ch 42 (Leather Accessories)</option>
                <option value="65">Ch 65 (Headgear)</option>
              </select>
            </div>
            <button
              onClick={() => loadHsn()}
              className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800"
            >
              Search
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <Plus className="w-4 h-4" /> Add Custom / CA-Verified HSN
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-sm">
              <input
                value={newHsn.code}
                onChange={(e) => setNewHsn({ ...newHsn, code: e.target.value })}
                placeholder="HSN Code (4/6/8 digits)"
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <input
                value={newHsn.description}
                onChange={(e) => setNewHsn({ ...newHsn, description: e.target.value })}
                placeholder="Official Description"
                className="px-3 py-2 border border-slate-300 rounded-lg md:col-span-2"
              />
              <button
                onClick={handleCreateCustomHsn}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white font-medium hover:bg-slate-800"
              >
                Save HSN
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase">
                <tr>
                  <th className="p-3">HSN Code</th>
                  <th className="p-3">Ch.</th>
                  <th className="p-3">Official Description</th>
                  <th className="p-3">UQC</th>
                  <th className="p-3">Dataset</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hsnResults.map((h) => (
                  <tr key={h.code} className="hover:bg-slate-50">
                    <td className="p-3 font-mono font-bold text-slate-900">{h.code}</td>
                    <td className="p-3">{h.chapter}</td>
                    <td className="p-3 max-w-xl">{h.description}</td>
                    <td className="p-3">{h.defaultUqc}</td>
                    <td className="p-3 text-slate-500">{h.datasetVersion}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: GST & BILLING CONFIGURATION */}
      {activeTab === "settings" && gstSettings && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-slate-700" />
                GST Registration &amp; Billing Configuration (v{gstSettings.configVersion || 1})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Keep Virasat Club storefront branding separate from Samrat Fashion&apos;s legal GST registration.
              </p>
            </div>
            <button
              onClick={handleSaveGstSettings}
              disabled={savingSettings}
              className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-50"
            >
              {savingSettings ? "Saving..." : "Save Configuration"}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Registration Mode</label>
              <select
                value={gstSettings.registrationMode}
                onChange={(e) => setGstSettings({ ...gstSettings, registrationMode: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="UNCONFIGURED">Unconfigured (Safe Default)</option>
                <option value="UNREGISTERED">Unregistered Business</option>
                <option value="COMPOSITION">Composition Taxpayer (Bill of Supply)</option>
                <option value="REGULAR">Regular GST Taxpayer (Tax Invoice)</option>
              </select>
            </div>
            <div className="flex items-center gap-2 pt-5">
              <input
                type="checkbox"
                id="confirmCa"
                checked={Boolean(gstSettings.confirmedByOwnerOrCA)}
                onChange={(e) => setGstSettings({ ...gstSettings, confirmedByOwnerOrCA: e.target.checked })}
                className="w-4 h-4"
              />
              <label htmlFor="confirmCa" className="text-xs font-semibold text-slate-800">
                Explicitly Confirmed by Owner / Chartered Accountant
              </label>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Registered Legal Business Name</label>
              <input
                value={gstSettings.legalBusinessName || ""}
                onChange={(e) => setGstSettings({ ...gstSettings, legalBusinessName: e.target.value })}
                placeholder="e.g. Samrat Fashion"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Trade Name / Storefront Brand</label>
              <input
                value={gstSettings.brandName || "Virasat Club"}
                onChange={(e) => setGstSettings({ ...gstSettings, brandName: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">GSTIN (15 Characters)</label>
              <input
                value={gstSettings.gstin || ""}
                onChange={(e) => setGstSettings({ ...gstSettings, gstin: e.target.value.toUpperCase() })}
                placeholder="e.g. 09XXXXX1234X1Z5"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Registered State</label>
              <select
                value={gstSettings.registeredAddress?.stateCode || ""}
                onChange={(e) => {
                  const st = states.find((x) => x.code === e.target.value);
                  setGstSettings({
                    ...gstSettings,
                    registeredAddress: {
                      ...gstSettings.registeredAddress,
                      stateCode: st?.code || "",
                      state: st?.name || "",
                    },
                  });
                }}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">-- Select State --</option>
                {states.map((st) => (
                  <option key={st.code} value={st.code}>
                    {st.code} — {st.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Registered Address Line 1</label>
              <input
                value={gstSettings.registeredAddress?.addressLine1 || ""}
                onChange={(e) =>
                  setGstSettings({
                    ...gstSettings,
                    registeredAddress: { ...gstSettings.registeredAddress, addressLine1: e.target.value },
                  })
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">City</label>
                <input
                  value={gstSettings.registeredAddress?.city || ""}
                  onChange={(e) =>
                    setGstSettings({
                      ...gstSettings,
                      registeredAddress: { ...gstSettings.registeredAddress, city: e.target.value },
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">PIN Code</label>
                <input
                  value={gstSettings.registeredAddress?.postalCode || ""}
                  onChange={(e) =>
                    setGstSettings({
                      ...gstSettings,
                      registeredAddress: { ...gstSettings.registeredAddress, postalCode: e.target.value },
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </div>

          {/* Document Numbering Series Reference (CGST Rule 46/49 <= 16 chars) */}
          <div className="pt-4 border-t border-slate-200">
            <h3 className="text-xs font-bold text-slate-700 uppercase mb-2">
              Document Numbering Series (CGST Rule 46/49, max 16 chars)
            </h3>
            <p className="text-xs text-slate-500 mb-3">
              Active financial-year format: <code className="bg-slate-100 px-1.5 py-0.5 rounded">{`{PREFIX}-{FY}-{SEQ6}`}</code>{" "}
              (e.g., <code className="bg-slate-100 px-1.5 py-0.5 rounded">SFI-26-27-000001</code>).
            </p>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-xs">
              {[
                { label: "Tax Invoice", prefix: gstSettings.documentNumbering?.invoicePrefix || "SFI" },
                { label: "Bill of Supply", prefix: gstSettings.documentNumbering?.billOfSupplyPrefix || "SFB" },
                { label: "Commercial Bill", prefix: "SFM" },
                { label: "Credit Note", prefix: gstSettings.documentNumbering?.creditNotePrefix || "SFC" },
                { label: "Debit Note", prefix: gstSettings.documentNumbering?.debitNotePrefix || "SFD" },
                { label: "Commercial Adj.", prefix: gstSettings.documentNumbering?.commercialNotePrefix || "SFA" },
              ].map((item) => (
                <div key={item.label} className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 flex items-center justify-between">
                  <span className="text-slate-600">{item.label}</span>
                  <span className="font-mono font-bold text-slate-900">{item.prefix}</span>
                </div>
              ))}
            </div>
          </div>

          {Array.isArray(gstSettings.registrationHistory) && gstSettings.registrationHistory.length > 0 && (
            <div className="pt-4 border-t border-slate-200">
              <h3 className="text-xs font-bold text-slate-600 uppercase mb-2">Configuration Version History</h3>
              <div className="space-y-1.5 text-xs text-slate-600">
                {gstSettings.registrationHistory.slice(-5).reverse().map((h: any) => (
                  <div key={h.version} className="flex justify-between bg-slate-50 px-3 py-2 rounded-lg">
                    <span>
                      <strong>v{h.version}</strong> · {h.registrationMode} · GSTIN: {h.gstin || "N/A"} · State: {h.stateCode || "-"}
                    </span>
                    <span>{formatDateIst(h.changedAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
