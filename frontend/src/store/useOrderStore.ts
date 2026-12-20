import { create } from "zustand";
import { api } from "@/lib/api";
import { countActiveCustomerOrders } from "@/lib/orderStatus";
import { Address } from "./useAddressStore";

export interface OrderItemSnapshot {
  _id?: string;
  productId: string;
  productSlug?: string;
  variantId: string;
  productName: string;
  productImage: string;
  selectedSize: string;
  selectedColor: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  cancelledQuantity?: number;
  cancelledAt?: string;
  cancellationReason?: string;
  cancelledValue?: number;
  freeDelivery?: boolean;

  // Custom Design V2 fields
  isCustomized?: boolean;
  customDesignId?: string;
  customConfigurations?: any[];
  customizationSnapshot?: {
    previewImage?: string;
    name?: string;
    printLocations?: string[];
    customFee?: number;
  };
  designFiles?: {
    url: string;
    fileType: string;
    filename?: string;
    uploadedAt?: string;
  }[];
  customizationNotes?: string;
  mockupImages?: {
    url: string;
    uploadedAt?: string;
    uploadedBy?: string;
  }[];
  approvalStatus?: 'pending_design' | 'mockup_sent' | 'approved' | 'revision_requested' | 'in_production';
  approvalHistory?: {
    status: string;
    note?: string;
    actor?: string;
    timestamp?: string;
  }[];
}

export interface Order {
  _id: string;
  orderNumber: string;
  userId: string;
  items: OrderItemSnapshot[];
  shippingAddress: Omit<Address, '_id' | 'isDefault'>;
  subtotal: number;
  discount: number;
  loyaltyPointsUsed?: number;
  shipping: number;
  tax: number;
  total: number;
  initialSubtotal?: number;
  initialDiscount?: number;
  initialTotal?: number;
  currency: string;
  status: 'PENDING' | 'CONFIRMED' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED' | 'EXPIRED';
  paymentStatus: 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';
  partiallyCancelled?: boolean;
  cancellationVersion?: number;
  cancellationOperations?: any[];
  approvalStatus?: 'pending_design' | 'mockup_sent' | 'approved' | 'revision_requested' | 'in_production';
  couponCode?: string;
  refunds?: any[];
  returns?: any[];
  shipment?: any;
  idempotencyKey?: string;
  shareableTrackingToken?: string;
  hasActiveTrackingToken?: boolean;
  isTrackingTokenRevoked?: boolean;
  trackingTokenExpiresAt?: string;
  deliveredAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface OrderState {
  orders: Order[];
  currentOrder: Order | null;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  page: number;
  totalPages: number;
  totalOrders: number;
  activeOrdersCount: number;
  hasMore: boolean;

  fetchOrders: () => Promise<void>;
  fetchMoreOrders: () => Promise<void>;
  fetchOrder: (id: string) => Promise<void>;
  createOrder: (
    addressId: string,
    idempotencyKey?: string,
    options?: { useLoyaltyPoints?: boolean; requestedLoyaltyPoints?: number }
  ) => Promise<Order>;
  cancelOrder: (id: string) => Promise<void>;
}

export const useOrderStore = create<OrderState>((set, get) => ({
  orders: [],
  currentOrder: null,
  isLoading: false,
  isLoadingMore: false,
  error: null,
  page: 1,
  totalPages: 1,
  totalOrders: 0,
  activeOrdersCount: 0,
  hasMore: false,

  fetchOrders: async () => {
    set({ isLoading: true, error: null });
    try {
      const res = await api.get("/orders?page=1&limit=20");
      const items: Order[] = res.data?.data ?? [];
      const pagination = res.data?.pagination || {};
      const totalPages = Math.max(1, Number(pagination.totalPages) || 1);
      const totalOrders = Number(pagination.total ?? items.length);
      const activeOrdersCount = Number(
        pagination.activeTotal ?? countActiveCustomerOrders(items)
      );
      set({
        orders: items,
        page: 1,
        totalPages,
        totalOrders,
        activeOrdersCount,
        hasMore: 1 < totalPages,
      });
    } catch (error: any) {
      if (error.response?.status !== 401) {
        set({ error: error.response?.data?.message || "Failed to load orders" });
      }
    } finally {
      set({ isLoading: false });
    }
  },

  fetchMoreOrders: async () => {
    const { isLoadingMore, hasMore, page, orders } = get();
    if (isLoadingMore || !hasMore) return;
    const nextPage = page + 1;
    set({ isLoadingMore: true, error: null });
    try {
      const res = await api.get(`/orders?page=${nextPage}&limit=20`);
      const nextItems: Order[] = res.data?.data ?? [];
      const pagination = res.data?.pagination || {};
      const existingIds = new Set(orders.map((o) => o._id));
      const merged = [...orders, ...nextItems.filter((o) => !existingIds.has(o._id))];
      const totalPages = Math.max(1, Number(pagination.totalPages) || get().totalPages);
      const totalOrders = Number(pagination.total ?? merged.length);
      const activeOrdersCount = Number(
        pagination.activeTotal ?? countActiveCustomerOrders(merged)
      );
      set({
        orders: merged,
        page: nextPage,
        totalPages,
        totalOrders,
        activeOrdersCount,
        hasMore: nextPage < totalPages,
      });
    } catch (error: any) {
      if (error.response?.status !== 401) {
        set({ error: error.response?.data?.message || "Failed to load more orders" });
      }
    } finally {
      set({ isLoadingMore: false });
    }
  },

  fetchOrder: async (id: string) => {
    const existingOrder = get().currentOrder;
    const isSameOrder = existingOrder && (existingOrder._id === id || existingOrder.orderNumber === id);
    set({ isLoading: !isSameOrder, error: null, currentOrder: isSameOrder ? existingOrder : null });
    try {
      const res = await api.get(`/orders/${id}`);
      set({ currentOrder: res.data?.data ?? null, error: null });
    } catch (error: any) {
      set({ error: error.response?.data?.message || "Failed to load order" });
      throw error;
    } finally {
      set({ isLoading: false });
    }
  },

  createOrder: async (
    addressId: string,
    idempotencyKey?: string,
    options?: { useLoyaltyPoints?: boolean; requestedLoyaltyPoints?: number }
  ) => {
    set({ isLoading: true, error: null });
    try {
      const res = await api.post("/orders", {
        addressId,
        idempotencyKey,
        ...(options?.useLoyaltyPoints ? { useLoyaltyPoints: true, requestedLoyaltyPoints: options.requestedLoyaltyPoints } : {}),
      });
      return res.data?.data;
    } catch (error: any) {
      set({ error: error.response?.data?.message || "Failed to create order" });
      throw error;
    } finally {
      set({ isLoading: false });
    }
  },

  cancelOrder: async (id: string) => {
    set({ isLoading: true, error: null });
    try {
      const res = await api.post(`/orders/${id}/cancel`);
      set({ currentOrder: res.data?.data ?? null });
      await get().fetchOrders();
    } catch (error: any) {
      set({ error: error.response?.data?.message || "Failed to cancel order" });
      throw error;
    } finally {
      set({ isLoading: false });
    }
  }
}));
