"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import axios from "axios";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { getOrderStatusBadges, isExpiredUnpaidOrder } from "@/lib/orderStatus";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import {
  STORE_DELIVERY_ESTIMATE,
  STORE_DISPATCH_PROMISE,
  STORE_STUDIO_LOCATION,
} from "@/lib/storeSettingsDefaults";
import {
  Search,
  Plus,
  Package,
  CreditCard,
  Truck,
  RotateCcw,
  HelpCircle,
  MessageSquare,
  ChevronDown,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Mail,
  Phone,
  Clock,
} from "lucide-react";
import { SITE_CONFIG } from "@/lib/seo";

interface TicketItem {
  _id: string;
  ticketNumber: string;
  subject: string;
  category: string;
  priority: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  orderId?: {
    _id: string;
    orderNumber: string;
    status: string;
    total: number;
  };
}

interface RecentOrder {
  _id: string;
  orderNumber: string;
  status: string;
  paymentStatus?: string;
  total: number;
  createdAt: string;
  items: Array<{ productName: string; quantity?: number; cancelledQuantity?: number }>;
  returns?: Array<{ status?: string; items?: Array<{ quantity?: number }> }>;
  refunds?: Array<{ status?: string }>;
}

export default function CustomerSupportClient() {
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuthStore();

  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [recentOrders, setRecentOrders] = useState<RecentOrder[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");

  // Create Ticket Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState("ORDER");
  const [description, setDescription] = useState("");
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createTicketError, setCreateTicketError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; type: "success" | "error" } | null>(null);

  // FAQ Accordion State
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const hasRestoredTicketDraftRef = useRef(false);

  useEffect(() => {
    const draft = loadFormDraft<{
      subject?: string;
      category?: string;
      description?: string;
      selectedOrderId?: string;
    }>("support_new_ticket");
    if (draft) {
      if (draft.subject) setSubject(draft.subject);
      if (draft.category) setCategory(draft.category);
      if (draft.description) setDescription(draft.description);
      if (draft.selectedOrderId) setSelectedOrderId(draft.selectedOrderId);
    }
    hasRestoredTicketDraftRef.current = true;
  }, []);

  useEffect(() => {
    if (!hasRestoredTicketDraftRef.current) return;
    saveFormDraft("support_new_ticket", {
      subject,
      category,
      description,
      selectedOrderId,
    });
  }, [subject, category, description, selectedOrderId]);

  // Fetch Customer Tickets & Recent Orders once auth finishes hydrating
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      setTickets([]);
      setRecentOrders([]);
      setIsLoading(false);
      return;
    }
    let active = true;
    async function fetchData() {
      setIsLoading(true);
      setError(null);
      try {
        const res = await api.get("/support/tickets");
        if (active && res.data?.success) {
          setTickets(res.data.data.tickets || []);
          setRecentOrders(res.data.data.recentOrders || []);
        }
      } catch (err: unknown) {
        if (!active) return;
        const e = err as { response?: { status?: number; data?: { message?: string } } };
        if (e.response?.status === 401) {
          setTickets([]);
          setRecentOrders([]);
          return;
        }
        setError(e.response?.data?.message || "Failed to load support center.");
      } finally {
        if (active) setIsLoading(false);
      }
    }
    fetchData();
    return () => {
      active = false;
    };
  }, [authLoading, isAuthenticated]);

  const handleOpenCreateTicket = (orderId?: string) => {
    if (authLoading) return;
    if (!isAuthenticated) {
      router.push("/login?redirect=/support");
      return;
    }
    if (orderId) setSelectedOrderId(orderId);
    setCreateTicketError(null);
    setIsModalOpen(true);
  };

  // Submit Create Ticket
  const handleCreateTicket = async () => {
    const cleanSubject = subject.trim();
    const cleanDesc = description.trim();
    setCreateTicketError(null);

    if (!cleanSubject) {
      setCreateTicketError("Please enter a subject.");
      return;
    }
    if (cleanSubject.length < 5) {
      setCreateTicketError(`Subject must be at least 5 characters (currently ${cleanSubject.length}).`);
      return;
    }
    if (!cleanDesc) {
      setCreateTicketError("Please provide a description of your inquiry.");
      return;
    }
    if (cleanDesc.length < 5) {
      setCreateTicketError(`Description must be at least 5 characters (currently ${cleanDesc.length}).`);
      return;
    }

    setIsSubmitting(true);
    setToast(null);

    try {
      const res = await api.post("/support/tickets", {
        subject: cleanSubject,
        category,
        description: cleanDesc,
        orderId: selectedOrderId || undefined,
      });
      if (res.data?.success) {
        clearFormDraft("support_new_ticket");
      }

      if (res.data?.success) {
        setTickets([res.data.data, ...tickets]);
        setIsModalOpen(false);
        setSubject("");
        setDescription("");
        setSelectedOrderId("");
        setCreateTicketError(null);
        setToast({ text: `Ticket #${res.data.data.ticketNumber} created successfully!`, type: "success" });
      }
    } catch (err: unknown) {
      let msg = "Failed to create ticket.";
      if (axios.isAxiosError(err)) {
        msg = err.response?.data?.message || msg;
      }
      setCreateTicketError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const categoriesList = [
    { key: "ORDER", label: "Orders", icon: Package },
    { key: "PAYMENT", label: "Payment", icon: CreditCard },
    { key: "DELIVERY", label: "Shipping", icon: Truck },
    { key: "RETURN", label: "Exchange", icon: RotateCcw },
    { key: "OTHER", label: "General", icon: HelpCircle },
  ];

  const allFaqs = [
    {
      category: "DELIVERY",
      q: "How do I track my order delivery?",
      a: `${STORE_DISPATCH_PROMISE} via our trusted express courier partners (estimated delivery: ${STORE_DELIVERY_ESTIMATE}). You can view real-time tracking milestones in your 'Orders' section or through the tracking link sent via email.`,
    },
    {
      category: "RETURN",
      q: "What is the return policy?",
      a: "We offer a 7-day doorstep return policy for unworn, unwashed garments with original tags intact. To return, open your delivered order in My Orders and submit a return (choose WRONG_SIZE if the size didn't fit). After pickup and quality check, your refund is credited within 5–7 business days — you can then re-order the right size. For a direct size swap without re-ordering, raise a 'Size Exchange & Returns' support ticket and our team will arrange a manual exchange.",
    },
    {
      category: "ORDER",
      q: "How do I choose the right Nehru jacket size?",
      a: "Measure around the fullest part of your chest over a shirt or kurta and match it with the Size Guide on the product page (sizes S to 2XL). If you prefer a relaxed fit for layering, consider sizing up.",
    },
    {
      category: "PAYMENT",
      q: "What payment methods do you support?",
      a: "We support 100% encrypted prepaid online checkout via Razorpay: UPI (Google Pay, PhonePe, Paytm, BHIM), all major Credit & Debit cards (Visa, MasterCard, RuPay), NetBanking, and Wallets.",
    },
    {
      category: "ORDER",
      q: "How do I care for my Nehru jacket and tailored menswear?",
      a: "Dry clean recommended to preserve collar structure and woven texture, or gently hand wash cold with mild detergent. Dry in shade and warm iron on the reverse side.",
    },
  ];

  // Filtered FAQs by category and search query
  const filteredFaqs = useMemo(() => {
    return allFaqs.filter((faq) => {
      const matchesCategory = selectedCategory === "All" || faq.category === selectedCategory;
      const matchesSearch =
        !searchQuery.trim() ||
        faq.q.toLowerCase().includes(searchQuery.toLowerCase().trim()) ||
        faq.a.toLowerCase().includes(searchQuery.toLowerCase().trim());
      return matchesCategory && matchesSearch;
    });
  }, [allFaqs, selectedCategory, searchQuery]);

  return (
    <div className="w-full max-w-4xl mx-auto space-y-8 sm:space-y-12">
      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-20 right-4 sm:right-6 z-50 px-5 py-3.5 rounded-lg shadow-xl text-white font-sans text-xs font-bold transition-all flex items-center gap-2 ${
            toast.type === "success" ? "bg-on-surface border border-on-secondary-fixed-variant" : "bg-red-600"
          }`}
        >
          {toast.type === "success" ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertCircle className="w-4 h-4 text-white" />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Header Section */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 border-b border-outline-variant/30 pb-6">
        <div>
          <h1 className="font-headline-lg text-2xl sm:text-3xl md:text-4xl font-bold text-on-surface uppercase tracking-tight mb-1.5">
            HELP &amp; SUPPORT CENTER
          </h1>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl leading-relaxed">
            Fast assistance for orders, courier tracking, and size exchanges.
          </p>
        </div>
        <button
          onClick={() => handleOpenCreateTicket()}
          disabled={authLoading}
          className="bg-brand text-white font-sans text-xs uppercase font-bold py-3 px-5 rounded-lg hover:bg-brand-hover transition-colors flex items-center justify-center gap-2 w-full sm:w-auto shadow-sm min-h-[44px] shrink-0 disabled:opacity-70"
        >
          <Plus className="w-4 h-4" />
          <span>{!authLoading && !isAuthenticated ? "Sign In to Create Ticket" : "Create Support Ticket"}</span>
        </button>
      </div>

      {/* Direct Contact Information */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <a
          href={`mailto:${SITE_CONFIG.email}`}
          className="flex items-start gap-3 p-4 rounded-xl bg-surface-container-lowest border border-outline-variant/40 hover:border-on-surface transition-colors"
        >
          <div className="w-9 h-9 rounded-lg bg-surface-container-high flex items-center justify-center text-on-surface shrink-0">
            <Mail className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold">Email Support</p>
            <p className="text-xs sm:text-sm font-bold text-on-surface truncate mt-0.5">{SITE_CONFIG.email}</p>
            <p className="text-[11px] text-on-surface-variant mt-0.5">Replies within 24 hours</p>
          </div>
        </a>
        <a
          href={`tel:${SITE_CONFIG.telephone.replace(/[^+\d]/g, "")}`}
          className="flex items-start gap-3 p-4 rounded-xl bg-surface-container-lowest border border-outline-variant/40 hover:border-on-surface transition-colors"
        >
          <div className="w-9 h-9 rounded-lg bg-surface-container-high flex items-center justify-center text-on-surface shrink-0">
            <Phone className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold">Call Customer Care</p>
            <p className="text-xs sm:text-sm font-bold text-on-surface truncate mt-0.5">{SITE_CONFIG.telephone}</p>
            <p className="text-[11px] text-on-surface-variant mt-0.5">Order &amp; sizing assistance</p>
          </div>
        </a>
        <div className="flex items-start gap-3 p-4 rounded-xl bg-surface-container-lowest border border-outline-variant/40">
          <div className="w-9 h-9 rounded-lg bg-surface-container-high flex items-center justify-center text-on-surface shrink-0">
            <Clock className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold">Support Hours</p>
            <p className="text-xs sm:text-sm font-bold text-on-surface mt-0.5">Mon–Sat, 10 AM – 7 PM IST</p>
            <p className="text-[11px] text-on-surface-variant mt-0.5">{`Virasat Club • ${STORE_STUDIO_LOCATION}`}</p>
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative w-full">
        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface-variant pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full bg-surface-container-lowest border border-outline-variant/50 rounded-xl py-3 pl-10 pr-10 text-base sm:text-sm text-on-surface placeholder:text-on-surface-variant focus:outline-none focus:border-on-surface transition-colors shadow-xs"
          placeholder="Search FAQs, tracking, size exchanges..."
        />
        {searchQuery && (
          <button
            onClick={() => setSearchQuery("")}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface p-1"
            aria-label="Clear search"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Topics Grid */}
      <div className="space-y-3">
        <div className="flex justify-between items-center">
          <h2 className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold">HELP TOPICS</h2>
          {selectedCategory !== "All" && (
            <button
              onClick={() => setSelectedCategory("All")}
              className="font-sans text-xs text-on-surface-variant hover:underline uppercase"
            >
              Reset Filter
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
          {categoriesList.map((cat) => {
            const Icon = cat.icon;
            const isSelected = selectedCategory === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setSelectedCategory(isSelected ? "All" : cat.key)}
                className={`border rounded-xl p-3.5 sm:p-4 flex flex-col items-center justify-center gap-2 transition-all cursor-pointer text-center ${
                  isSelected
                    ? "border-on-surface bg-on-surface text-white shadow-xs"
                    : "border-outline-variant/40 bg-surface-container-lowest text-on-surface hover:border-on-surface hover:bg-surface-container-low"
                }`}
              >
                <Icon className={`w-5 h-5 ${isSelected ? "text-white" : "text-on-surface-variant"}`} />
                <span className="font-sans text-xs font-bold uppercase tracking-tight">{cat.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Recent Orders Rail (only shown if user has active orders) */}
      {(() => {
        const visibleRecentOrders = recentOrders.filter((ord) => !isExpiredUnpaidOrder(ord));
        if (visibleRecentOrders.length === 0) return null;
        return (
          <div className="space-y-3">
            <h2 className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold">YOUR RECENT ORDERS</h2>
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-4 px-4 sm:mx-0 sm:px-0 hide-scrollbar">
              {visibleRecentOrders.map((ord) => {
                const badge = getOrderStatusBadges(ord)[0];
                return (
                  <div
                    key={ord._id}
                    className="w-72 bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 flex-shrink-0 shadow-xs flex flex-col justify-between streetwear-card"
                  >
                    <div>
                      <div className="flex justify-between items-center mb-1.5">
                        <span className="font-mono text-xs font-bold text-on-surface">#{ord.orderNumber}</span>
                        <span className="bg-surface-container-high text-on-surface font-sans text-xs font-bold uppercase px-2 py-0.5 rounded">
                          {badge.label}
                        </span>
                      </div>
                      <p className="font-body-md text-xs text-on-surface-variant truncate">
                        {ord.items[0]?.productName || "Clothing Item"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenCreateTicket(ord._id)}
                      className="mt-3.5 w-full py-2 rounded-lg border border-outline-variant/60 hover:bg-surface-container text-xs font-sans font-bold uppercase text-on-surface transition-colors"
                    >
                      Get Help with Order
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Support Tickets Section */}
      <div className="space-y-3">
        <h2 className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold">YOUR SUPPORT TICKETS</h2>
        {authLoading || isLoading ? (
          <div className="p-8 text-center text-on-surface-variant font-sans text-xs">Loading support tickets...</div>
        ) : error ? (
          <div className="p-4 bg-red-50 text-red-700 border border-red-200 rounded-xl text-center text-xs font-sans font-bold">{error}</div>
        ) : !isAuthenticated ? (
          <div className="p-6 sm:p-8 text-center bg-surface-container-lowest rounded-xl border border-outline-variant/30 space-y-3">
            <MessageSquare className="w-8 h-8 text-on-surface-variant mx-auto" />
            <h3 className="font-headline-sm text-base font-bold text-on-surface">Tracking an existing support request?</h3>
            <p className="text-xs text-on-surface-variant max-w-sm mx-auto">
              Sign in with your account email to view open tickets, staff replies, and resolution history.
            </p>
            <Link
              href="/login?redirect=/support"
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-brand text-white font-sans text-xs uppercase font-bold rounded-lg hover:bg-brand-hover transition-colors"
            >
              Sign In to View Tickets
            </Link>
          </div>
        ) : tickets.length === 0 ? (
          <div className="p-8 sm:p-10 text-center bg-surface-container-lowest rounded-xl border border-outline-variant/30 space-y-2">
            <MessageSquare className="w-8 h-8 text-on-surface-variant mx-auto mb-1" />
            <p className="font-headline-sm text-sm font-bold text-on-surface">No open support tickets.</p>
            <p className="text-xs text-on-surface-variant max-w-sm mx-auto">
              Need assistance with an order? Click &quot;Create Support Ticket&quot; above.
            </p>
          </div>
        ) : (
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/30 overflow-hidden divide-y divide-outline-variant/20 shadow-xs">
            {tickets.map((t) => (
              <div
                key={t._id}
                onClick={() => router.push(`/support/${t._id}`)}
                className="p-4 sm:p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 sm:gap-4 hover:bg-surface-container-low transition-colors cursor-pointer group"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2.5 mb-1 flex-wrap">
                    <span className="font-sans text-xs font-bold text-on-surface">#{t.ticketNumber}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-xs font-sans font-bold uppercase tracking-wider ${
                        t.status === "RESOLVED" || t.status === "CLOSED"
                          ? "bg-emerald-100 text-emerald-800"
                          : t.status === "WAITING_FOR_CUSTOMER"
                          ? "bg-blue-100 text-blue-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {t.status}
                    </span>
                    <span className="font-sans text-xs text-on-surface-variant">
                      {new Date(t.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <h3 className="font-bold text-sm text-on-surface truncate group-hover:text-primary transition-colors">
                    {t.subject}
                  </h3>
                  <p className="text-xs text-on-surface-variant mt-0.5 font-sans">
                    Category: {t.category} {t.orderId ? `• Order #${t.orderId.orderNumber}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  className="px-3.5 py-1.5 rounded border border-outline-variant/50 font-sans text-xs font-bold uppercase hover:bg-surface-container text-on-surface transition-colors shrink-0"
                >
                  View Thread &rarr;
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Popular FAQs Accordion */}
      <div className="bg-surface-container-lowest p-5 sm:p-8 rounded-xl border border-outline-variant/30 space-y-4 shadow-xs">
        <div className="flex justify-between items-center border-b border-outline-variant/20 pb-3">
          <h2 className="font-sans text-xs uppercase tracking-wider text-on-surface-variant font-bold">FREQUENTLY ASKED QUESTIONS</h2>
          <span className="font-sans text-xs text-on-surface-variant">{filteredFaqs.length} FAQs</span>
        </div>

        {filteredFaqs.length === 0 ? (
          <div className="py-8 text-center text-on-surface-variant text-xs space-y-2">
            <p>No FAQs match your search &quot;{searchQuery}&quot;.</p>
            <button
              onClick={() => {
                setSearchQuery("");
                setSelectedCategory("All");
              }}
              className="text-on-surface font-sans font-bold uppercase underline"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="divide-y divide-outline-variant/20">
            {filteredFaqs.map((faq, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={idx} className="py-4">
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full flex justify-between items-center text-left font-bold text-sm sm:text-base text-on-surface gap-4 cursor-pointer"
                  >
                    <span>{faq.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-on-surface-variant shrink-0 transition-transform duration-200 ${
                        isOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <p className="text-xs sm:text-sm text-on-surface-variant mt-2.5 leading-relaxed font-body-sm">
                      {faq.a}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Ticket Modal Dialog */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-surface-container-lowest w-full max-w-lg rounded-2xl shadow-2xl border border-outline-variant/30 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 sm:px-6 py-4 border-b border-outline-variant/20 flex justify-between items-center bg-surface-container-lowest sticky top-0 z-10">
              <h2 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface uppercase tracking-tight">
                Create Support Ticket
              </h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {createTicketError && (
              <div className="mx-5 sm:mx-6 mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs font-sans text-red-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{createTicketError}</span>
              </div>
            )}

            <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
              <div>
                <label className="block font-sans text-xs uppercase font-bold text-on-surface-variant mb-1.5">
                  Subject * (Min 5 chars)
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full bg-surface-container-low border border-outline-variant/40 rounded-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface focus:outline-none focus:border-on-surface transition-colors"
                  placeholder="e.g. Size exchange request for order"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-sans text-xs uppercase font-bold text-on-surface-variant mb-1.5">
                    Category
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full bg-surface-container-low border border-outline-variant/40 rounded-lg px-3 py-2.5 text-xs font-sans font-bold text-on-surface focus:outline-none focus:border-on-surface transition-colors"
                  >
                    <option value="ORDER">Orders & Tracking</option>
                    <option value="PAYMENT">Payment & UPI</option>
                    <option value="DELIVERY">Shipping & Courier</option>
                    <option value="RETURN">Size Exchange & Returns</option>
                    <option value="REFUND">Refund Status</option>
                    <option value="PRODUCT">Garment Quality</option>
                    <option value="OTHER">Other Inquiry</option>
                  </select>
                </div>

                <div>
                  <label className="block font-sans text-xs uppercase font-bold text-on-surface-variant mb-1.5">
                    Link Order (Optional)
                  </label>
                  <select
                    value={selectedOrderId}
                    onChange={(e) => setSelectedOrderId(e.target.value)}
                    className="w-full bg-surface-container-low border border-outline-variant/40 rounded-lg px-3 py-2.5 text-xs font-sans font-bold text-on-surface focus:outline-none focus:border-on-surface transition-colors"
                  >
                    <option value="">None</option>
                    {recentOrders.map((o) => (
                      <option key={o._id} value={o._id}>
                        #{o.orderNumber}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-1.5">
                  <label className="block font-sans text-xs uppercase font-bold text-on-surface-variant">
                    Description * (Min 5 chars)
                  </label>
                  <span className={`text-xs font-sans ${description.trim().length < 5 ? "text-amber-600" : "text-on-surface-variant"}`}>
                    {description.trim().length} chars (min 5)
                  </span>
                </div>
                <textarea
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    if (createTicketError) setCreateTicketError(null);
                  }}
                  rows={4}
                  className="w-full bg-surface-container-low border border-outline-variant/40 rounded-lg p-3 text-base sm:text-sm text-on-surface focus:outline-none focus:border-on-surface transition-colors resize-none"
                  placeholder="Provide detailed information regarding your inquiry..."
                />
              </div>
            </div>

            <div className="p-4 sm:p-5 border-t border-outline-variant/20 bg-surface-container-lowest flex justify-end gap-3 sticky bottom-0">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2.5 border border-outline-variant/60 font-sans text-xs font-bold uppercase rounded-lg text-on-surface hover:bg-surface-container-low transition-colors min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateTicket}
                disabled={isSubmitting}
                className="px-5 py-2.5 bg-brand text-white font-sans text-xs font-bold uppercase rounded-lg hover:bg-brand-hover transition-colors shadow-sm disabled:opacity-40 flex items-center gap-2 min-h-[44px]"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Submitting...</span>
                  </>
                ) : (
                  <span>Submit Ticket</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
