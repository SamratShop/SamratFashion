import { Request, Response, NextFunction } from "express";
import { Cart } from "../models/Cart";
import { Product, ProductStatus } from "../models/Product";
import { AppError } from "../utils/AppError";
import mongoose from "mongoose";
import { validateAndCalculateCouponDiscount } from "../utils/couponEngine";
import { applyCouponSchema } from "../utils/couponValidation";
import { PricingService } from "../services/pricingService";
import { calculateShipping, getStoreSettings } from "../services/storeSettingsService";

const resolveVariantDisplayImage = (product: any, variant: any): string | undefined => {
  if (variant?.images && variant.images.length > 0) {
    return variant.images[0];
  }
  if (variant?.color && Array.isArray(product?.variants)) {
    const sameColor = product.variants.find(
      (v: any) => v.color === variant.color && Array.isArray(v.images) && v.images.length > 0
    );
    if (sameColor) return sameColor.images[0];
  }
  return Array.isArray(product?.images) ? product.images[0] : undefined;
};

const getCalculatedCart = async (userId: string) => {
  let cart = await Cart.findOne({ userId });
  if (!cart) {
    cart = await Cart.create({ userId, items: [] });
  }

  await cart.populate({
    path: "items.productId",
    select: "name slug basePrice mrp discount images variants status isAvailable categoryId themeIds freeDelivery",
  });

  let subtotal = 0;
  let availableItemCount = 0;
  let allItemsFreeDelivery = true;
  const itemsWithPrices = [];

  for (let i = 0; i < cart.items.length; i++) {
    const item: any = cart.items[i];
    const product = item.productId;
    const rawItemObj = typeof item.toObject === "function" ? item.toObject() : { ...item };

    if (!product || product.status !== ProductStatus.ACTIVE) {
      allItemsFreeDelivery = false;
      itemsWithPrices.push({
        ...rawItemObj,
        productId: product
          ? {
              _id: product._id,
              name: product.name,
              slug: product.slug,
              images: product.images || [],
              basePrice: product.basePrice || 0,
            }
          : {
              _id: String(rawItemObj.productId || ""),
              name: "Unavailable Product",
              slug: "",
              images: [],
              basePrice: 0,
            },
        variantDetails: {
          size: rawItemObj.variantDetails?.size || "",
          color: rawItemObj.variantDetails?.color || "",
          hexCode: rawItemObj.variantDetails?.hexCode || "",
          sku: rawItemObj.variantDetails?.sku || "",
          stock: 0,
          image: Array.isArray(product?.images) ? product.images[0] : rawItemObj.variantDetails?.image,
        },
        isAvailable: false,
        unavailableReason: "PRODUCT_UNAVAILABLE",
        unavailableMessage: "This item is no longer available",
        unitPrice: 0,
        lineTotal: 0,
      });
      continue;
    }

    const variant = Array.isArray(product.variants)
      ? product.variants.find((v: any) => v._id.toString() === item.variantId.toString())
      : undefined;

    if (!variant) {
      allItemsFreeDelivery = false;
      itemsWithPrices.push({
        ...rawItemObj,
        productId: {
          _id: product._id,
          name: product.name,
          slug: product.slug,
          images: product.images || [],
          basePrice: product.basePrice,
          categoryId: product.categoryId,
          themeIds: product.themeIds,
        },
        variantDetails: {
          size: rawItemObj.variantDetails?.size || "",
          color: rawItemObj.variantDetails?.color || "",
          hexCode: rawItemObj.variantDetails?.hexCode || "",
          sku: rawItemObj.variantDetails?.sku || "",
          stock: 0,
          image: Array.isArray(product.images) ? product.images[0] : undefined,
        },
        isAvailable: false,
        unavailableReason: "VARIANT_DELETED",
        unavailableMessage: "This item is no longer available — please choose another option",
        unitPrice: 0,
        lineTotal: 0,
      });
      continue;
    }

    const displayImage = resolveVariantDisplayImage(product, variant);
    const refreshedVariantDetails = {
      size: variant.size,
      color: variant.color,
      hexCode: variant.hexCode || "",
      sku: variant.sku || "",
      stock: Number(variant.stock ?? 0),
      image: displayImage,
    };
    const productSummary = {
      _id: product._id,
      name: product.name,
      slug: product.slug,
      images: product.images,
      basePrice: product.basePrice,
      categoryId: product.categoryId,
      themeIds: product.themeIds,
    };

    const computedQty = item.isCustomized
      ? (item.customConfigurations?.reduce(
          (acc: number, c: any) => acc + (c.sizeDistribution?.reduce((s: number, d: any) => s + (d.quantity || 0), 0) || 0),
          0
        ) || item.quantity || 1)
      : item.quantity;

    if (!item.isCustomized && (variant.isAvailable === false || Number(variant.stock ?? 0) <= 0)) {
      allItemsFreeDelivery = false;
      itemsWithPrices.push({
        _id: item._id,
        productId: productSummary,
        variantId: item.variantId,
        isCustomized: item.isCustomized,
        customConfigurations: item.customConfigurations,
        variantDetails: refreshedVariantDetails,
        quantity: computedQty,
        isAvailable: false,
        unavailableReason: "OUT_OF_STOCK",
        unavailableMessage: "Out of stock",
        unitPrice: 0,
        lineTotal: 0,
      });
      continue;
    }

    if (!item.isCustomized && Number(variant.stock ?? 0) < computedQty) {
      allItemsFreeDelivery = false;
      itemsWithPrices.push({
        _id: item._id,
        productId: productSummary,
        variantId: item.variantId,
        isCustomized: item.isCustomized,
        customConfigurations: item.customConfigurations,
        variantDetails: refreshedVariantDetails,
        quantity: computedQty,
        isAvailable: false,
        unavailableReason: "INSUFFICIENT_STOCK",
        unavailableMessage: `Only ${Number(variant.stock ?? 0)} left in stock`,
        unitPrice: 0,
        lineTotal: 0,
      });
      continue;
    }

    try {
      // Use authoritative pricing service
      const snapshot = await PricingService.calculateItemPricing({
        productId: product._id.toString(),
        variantId: item.variantId.toString(),
        quantity: item.quantity,
        isCustomized: item.isCustomized,
        customConfigurations: item.customConfigurations,
      });

      availableItemCount++;
      if (!product.freeDelivery) {
        allItemsFreeDelivery = false;
      }

      // Attach updated snapshot & variant details to cart so future redeploys preserve colour/size/SKU
      cart.items[i].pricingSnapshot = snapshot;
      cart.items[i].variantDetails = {
        size: variant.size,
        color: variant.color,
        hexCode: variant.hexCode || "",
        sku: variant.sku || "",
        image: displayImage,
      };

      subtotal += snapshot.total; // The total per item group (includes bulk discounts)

      itemsWithPrices.push({
        _id: item._id,
        productId: productSummary,
        variantId: item.variantId,
        isCustomized: item.isCustomized,
        customConfigurations: item.customConfigurations,
        variantDetails: refreshedVariantDetails,
        quantity: computedQty,
        unitPrice: snapshot.subtotal / (computedQty || 1), // Approximate unit for display
        lineTotal: snapshot.total,
        isAvailable: true,
      });
    } catch (err) {
      // If validation fails, mark as unavailable with refreshed metadata
      allItemsFreeDelivery = false;
      itemsWithPrices.push({
        _id: item._id,
        productId: productSummary,
        variantId: item.variantId,
        isCustomized: item.isCustomized,
        customConfigurations: item.customConfigurations,
        variantDetails: refreshedVariantDetails,
        quantity: computedQty,
        isAvailable: false,
        unavailableReason: "OUT_OF_STOCK",
        unavailableMessage: "Out of stock",
        unitPrice: 0,
        lineTotal: 0,
      });
    }
  }

  // Save the calculated snapshots back to the cart DB so it's always up to date
  await cart.save();

  let discount = 0;
  let appliedCoupon = null;

  if (cart.couponCode) {
    try {
      const couponResult = await validateAndCalculateCouponDiscount(cart.couponCode, userId, itemsWithPrices);
      discount = couponResult.discountAmount;
      appliedCoupon = couponResult.coupon;
    } catch (err) {
      cart.couponCode = undefined;
      await cart.save();
    }
  }

  const storeSettings = await getStoreSettings();
  const shipping = availableItemCount > 0
    ? calculateShipping(subtotal, discount, storeSettings, {
        allItemsFreeDelivery,
      })
    : 0;
  const total = Math.max(0, subtotal - discount + shipping);

  return {
    _id: cart._id,
    userId: cart.userId,
    items: itemsWithPrices,
    coupon: appliedCoupon,
    summary: {
      subtotal,
      discount,
      shipping,
      tax: 0,
      total,
      freeShippingThreshold: storeSettings.freeShippingThreshold,
      standardShippingFee: storeSettings.standardShippingFee,
      allItemsFreeDelivery: availableItemCount > 0 && allItemsFreeDelivery,
    },
  };
};

export const getCart = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    const calculatedCart = await getCalculatedCart(userId);
    res.status(200).json({ success: true, data: calculatedCart, code: "SUCCESS" });
  } catch (error) {
    next(error);
  }
};

export const addItemToCart = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    const { productId, variantId, quantity, isCustomized, customConfigurations } = req.body;

    if (isCustomized || (Array.isArray(customConfigurations) && customConfigurations.length > 0)) {
      throw new AppError("Custom design features are disabled for this deployment", 503, "CUSTOM_DESIGN_DISABLED");
    }

    if (!productId || (!variantId && !isCustomized)) {
      throw new AppError("Invalid cart item data", 400, "VALIDATION_ERROR");
    }

    const parsedQty = Math.floor(Number(quantity || 1));
    if (!isCustomized && (!Number.isFinite(parsedQty) || parsedQty < 1)) {
      throw new AppError("Quantity must be a positive integer", 400, "VALIDATION_ERROR");
    }

    // Call pricing service merely to validate everything
    const snapshot = await PricingService.calculateItemPricing({
      productId,
      variantId,
      quantity: parsedQty,
      isCustomized,
      customConfigurations,
    });

    let cart = await Cart.findOne({ userId });
    if (!cart) cart = new Cart({ userId, items: [] });

    const productDoc: any = await Product.findById(productId).select("variants images").lean();
    const matchedVariant = Array.isArray(productDoc?.variants)
      ? productDoc.variants.find((v: any) => v._id.toString() === String(variantId))
      : undefined;
    const variantSnapshot = matchedVariant
      ? {
          size: matchedVariant.size,
          color: matchedVariant.color,
          hexCode: matchedVariant.hexCode || "",
          sku: matchedVariant.sku || "",
          image: resolveVariantDisplayImage(productDoc, matchedVariant),
        }
      : undefined;

    if (isCustomized) {
      if (!Array.isArray(customConfigurations)) {
        throw new AppError("Invalid custom configurations", 400, "VALIDATION_ERROR");
      }

      const totalCustomQty = customConfigurations?.reduce((acc: number, c: any) => {
        const configQty = c.sizeDistribution?.reduce((s: number, d: any) => {
          const q = Math.floor(Number(d.quantity));
          if (!Number.isFinite(q) || q < 0) {
            throw new AppError("Invalid size distribution quantity", 400, "VALIDATION_ERROR");
          }
          return s + q;
        }, 0) || 0;
        return acc + configQty;
      }, 0) || parsedQty;

      if (!Number.isFinite(totalCustomQty) || totalCustomQty < 1) {
        throw new AppError("Quantity must be a positive integer", 400, "VALIDATION_ERROR");
      }

      cart.items.push({
        productId: new mongoose.Types.ObjectId(productId),
        variantId: new mongoose.Types.ObjectId(variantId),
        quantity: totalCustomQty,
        isCustomized: true,
        customConfigurations,
        pricingSnapshot: snapshot,
      });
    } else {
      const existingItemIndex = cart.items.findIndex(
        (item) => item.productId.toString() === productId && item.variantId.toString() === variantId && !item.isCustomized
      );
      if (existingItemIndex > -1) {
        cart.items[existingItemIndex].quantity += parsedQty;
        if (variantSnapshot) {
          cart.items[existingItemIndex].variantDetails = variantSnapshot;
        }
      } else {
        cart.items.push({
          productId: new mongoose.Types.ObjectId(productId),
          variantId: new mongoose.Types.ObjectId(variantId),
          quantity: parsedQty,
          isCustomized: false,
          variantDetails: variantSnapshot,
          pricingSnapshot: snapshot,
        });
      }
    }

    await cart.save();
    const calculatedCart = await getCalculatedCart(userId);

    res.status(200).json({ success: true, data: calculatedCart, code: "SUCCESS" });
  } catch (error) {
    next(error);
  }
};

export const updateCartItemQuantity = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    const itemId = req.params.itemId as string; // This can be actual _id for custom items
    const { quantity, customConfigurations } = req.body;

    const cart = await Cart.findOne({ userId });
    if (!cart) throw new AppError("Cart not found", 404, "NOT_FOUND");

    // First try by mongo _id (useful for custom items)
    let item = cart.items.find((i) => i._id?.toString() === itemId);
    
    // If not found, try by product_variant format (legacy/standard)
    if (!item && itemId.includes("_")) {
      const [pid, vid] = itemId.split("_");
      item = cart.items.find((i) => i.productId.toString() === pid && i.variantId.toString() === vid && !i.isCustomized);
    }

    if (!item) throw new AppError("Item not in cart", 404, "NOT_FOUND");

    if (item.isCustomized || (Array.isArray(customConfigurations) && customConfigurations.length > 0)) {
      throw new AppError("Custom design features are disabled for this deployment", 503, "CUSTOM_DESIGN_DISABLED");
    }

    const parsedQty = Math.floor(Number(quantity));
    if (!Number.isFinite(parsedQty) || parsedQty < 1) {
      throw new AppError("Quantity must be a positive integer", 400, "VALIDATION_ERROR");
    }
    item.quantity = parsedQty;

    // Validates via pricing service implicitly when saving in getCalculatedCart
    await cart.save();
    const calculatedCart = await getCalculatedCart(userId);

    res.status(200).json({ success: true, data: calculatedCart, code: "SUCCESS" });
  } catch (error) {
    next(error);
  }
};

export const removeCartItem = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    const itemId = req.params.itemId as string;

    const cart = await Cart.findOne({ userId });
    if (!cart) throw new AppError("Cart not found", 404, "NOT_FOUND");

    const initialLength = cart.items.length;
    // 1. First attempt to remove by exact cart item MongoDB _id
    cart.items = cart.items.filter((i) => i._id?.toString() !== itemId);

    // 2. If no item was removed by _id, try composite pid_vid key matching
    if (cart.items.length === initialLength && itemId.includes("_")) {
      const [pid, vid] = itemId.split("_");
      cart.items = cart.items.filter(
        (i) => !(i.productId.toString() === pid && i.variantId.toString() === vid)
      );
    }

    await cart.save();
    const calculatedCart = await getCalculatedCart(userId);

    res.status(200).json({ success: true, data: calculatedCart, code: "SUCCESS" });
  } catch (error) {
    next(error);
  }
};

export const applyCoupon = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    const { code } = applyCouponSchema.parse(req.body);

    let cart = await Cart.findOne({ userId });
    if (!cart || cart.items.length === 0) throw new AppError("Cart is empty", 400, "CART_EMPTY");

    const calculatedBefore = await getCalculatedCart(userId);
    const result = await validateAndCalculateCouponDiscount(code, userId, calculatedBefore.items);

    cart.couponCode = result.coupon.code;
    await cart.save();
    
    const calculatedCart = await getCalculatedCart(userId);
    res.status(200).json({ success: true, message: `Coupon applied`, data: calculatedCart, code: "SUCCESS" });
  } catch (error) {
    next(error);
  }
};

export const removeCoupon = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    const cart = await Cart.findOne({ userId });
    if (cart) {
      cart.couponCode = undefined;
      await cart.save();
    }
    const calculatedCart = await getCalculatedCart(userId);
    res.status(200).json({ success: true, message: "Coupon removed", data: calculatedCart, code: "SUCCESS" });
  } catch (error) {
    next(error);
  }
};

export const clearCart = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = (req as any).user?.id;
    const cart = await Cart.findOne({ userId });
    if (cart) {
      cart.items = [];
      cart.couponCode = undefined;
      await cart.save();
    }
    res.status(200).json({
      success: true,
      data: { items: [], summary: { subtotal: 0, discount: 0, shipping: 0, tax: 0, total: 0 } },
      code: "SUCCESS"
    });
  } catch (error) {
    next(error);
  }
};
