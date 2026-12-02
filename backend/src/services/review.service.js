const mongoose = require("mongoose");

const Review = require("../models/Review");
const reviewRepository = require("../repositories/review.repository");
const productRepository = require("../repositories/product.repository");
const orderRepository = require("../repositories/order.repository");
const customerRepository = require("../repositories/customer.repository");
const AppError = require("../errors/AppError");
const { maskPersonName } = require("../utils/masking.util");

const validateObjectId = (value, fieldName) => {
  if (!mongoose.isValidObjectId(value)) {
    throw new AppError(
      `Invalid ${fieldName}`,
      400,
      `INVALID_${fieldName.toUpperCase()}`
    );
  }
};

const getActiveCustomer = async (userId) => {
  validateObjectId(userId, "user ID");

  const customer =
    await customerRepository.findByUserId(userId);

  if (!customer || !customer.isActive) {
    throw new AppError(
      "Active customer profile not found",
      404,
      "CUSTOMER_NOT_FOUND"
    );
  }

  return customer;
};

const getActiveProduct = async (productId) => {
  validateObjectId(productId, "product ID");

  const product =
    await productRepository.findById(productId);

  if (
    !product ||
    product.status !== "active" ||
    product.deletedAt
  ) {
    throw new AppError(
      "Product not found",
      404,
      "PRODUCT_NOT_FOUND"
    );
  }

  return product;
};

const getCustomerOrder = async (
  orderId,
  customerId
) => {
  validateObjectId(orderId, "order ID");

  const order =
    await orderRepository.findById(orderId);

  if (
    !order ||
    order.customerId.toString() !==
      customerId.toString()
  ) {
    throw new AppError(
      "Order not found",
      404,
      "ORDER_NOT_FOUND"
    );
  }

  return order;
};

const createReview = async ({
  userId,
  productId,
  productVariantId = null,
  orderId,
  rating,
  title = null,
  comment = null,
}) => {
  const { isFeatureEnabled } = require("./storefront-settings.service");
  const reviewsEnabled = await isFeatureEnabled("reviews");
  if (!reviewsEnabled) {
    throw new AppError(
      "Product reviews are currently disabled by platform administration",
      403,
      "REVIEWS_DISABLED"
    );
  }

  const customer =
    await getActiveCustomer(userId);

  const product =
    await getActiveProduct(productId);

  if (productVariantId !== null) {
    validateObjectId(
      productVariantId,
      "product variant ID"
    );
  }

  const order =
    await getCustomerOrder(
      orderId,
      customer._id
    );

  if (
    !["delivered", "completed"].includes(
      order.status
    )
  ) {
    throw new AppError(
      "Reviews can only be submitted for delivered or completed orders",
      409,
      "ORDER_NOT_ELIGIBLE_FOR_REVIEW"
    );
  }

  const purchasedItem =
    order.items.find((item) => {
      const sameProduct =
        item.productId.toString() ===
        productId.toString();

      if (!sameProduct) {
        return false;
      }

      if (!productVariantId) {
        return true;
      }

      return (
        item.productVariantId.toString() ===
        productVariantId.toString()
      );
    });

  if (!purchasedItem) {
    throw new AppError(
      "Product was not purchased in this order",
      409,
      "PRODUCT_NOT_IN_ORDER"
    );
  }

  const existing =
    await reviewRepository.findByProductAndCustomerOrder(
      productId,
      customer._id,
      orderId
    );

  if (existing) {
    throw new AppError(
      "Review already exists for this product and order",
      409,
      "REVIEW_ALREADY_EXISTS"
    );
  }

  return reviewRepository.create({
    productId: product._id,
    productVariantId,
    customerId: customer._id,
    orderId: order._id,
    rating,
    title,
    comment,
    isVerifiedPurchase: true,
    status: "pending",
  });
};

const getReviewById = async (
  reviewId,
  options = {}
) => {
  validateObjectId(reviewId, "review ID");

  const review =
    await reviewRepository.findById(
      reviewId,
      options
    );

  if (!review) {
    throw new AppError(
      "Review not found",
      404,
      "REVIEW_NOT_FOUND"
    );
  }

  return review;
};

/**
 * Explicit Public Review Serializer
 * Strips all internal identifiers (customerId, userId, orderId, helpfulVoters, moderationReason, metadata)
 * while preserving storefront rendering fields and masked reviewer identity.
 */
const serializePublicReview = (review) => {
  if (!review) return null;

  let rawName = null;
  const user = review.customerId?.userId;
  if (user) {
    if (user.name) {
      rawName = user.name;
    } else if (user.firstName) {
      rawName = `${user.firstName} ${user.lastName || ""}`.trim();
    }
  }

  const maskedName = maskPersonName(rawName, "Verified Customer");

  return {
    _id: review._id,
    id: review._id,
    productId: review.productId,
    productVariantId: review.productVariantId || null,
    rating: review.rating,
    title: review.title || null,
    comment: review.comment || null,
    isVerifiedPurchase: Boolean(review.isVerifiedPurchase),
    userName: maskedName,
    userDisplayName: maskedName,
    vendorResponse: review.vendorResponse || null,
    vendorRespondedAt: review.vendorRespondedAt || null,
    helpfulCount:
      typeof review.helpfulCount === "number"
        ? review.helpfulCount
        : Array.isArray(review.helpfulVoters)
        ? review.helpfulVoters.length
        : 0,
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  };
};

const getProductReviews = async (
  productId
) => {
  await getActiveProduct(productId);

  const reviews = await Review.find({
    productId,
    status: "approved",
  })
    .populate({
      path: "customerId",
      select: "userId",
      populate: { path: "userId", select: "name firstName lastName" },
    })
    .sort({ createdAt: -1 })
    .lean();

  return reviews.map(serializePublicReview);
};

const updateReview = async (
  reviewId,
  userId,
  data
) => {
  const customer =
    await getActiveCustomer(userId);

  const review =
    await getReviewById(reviewId);

  if (
    review.customerId.toString() !==
    customer._id.toString()
  ) {
    throw new AppError(
      "You are not allowed to modify this review",
      403,
      "REVIEW_ACCESS_DENIED"
    );
  }

  if (review.status !== "pending") {
    throw new AppError(
      "Only pending reviews can be edited",
      409,
      "REVIEW_NOT_EDITABLE"
    );
  }

  return reviewRepository.updateById(
    reviewId,
    {
      ...(data.rating !== undefined && {
        rating: data.rating,
      }),
      ...(data.title !== undefined && {
        title: data.title,
      }),
      ...(data.comment !== undefined && {
        comment: data.comment,
      }),
    }
  );
};

const moderateReview = async (
  reviewId,
  status,
  moderationReason = null
) => {
  validateObjectId(reviewId, "review ID");

  if (
    !["approved", "rejected", "hidden"].includes(
      status
    )
  ) {
    throw new AppError(
      "Invalid review moderation status",
      400,
      "INVALID_REVIEW_STATUS"
    );
  }

  if (
    status === "rejected" &&
    (!moderationReason ||
      !moderationReason.trim())
  ) {
    throw new AppError(
      "Moderation reason is required when rejecting a review",
      400,
      "MODERATION_REASON_REQUIRED"
    );
  }

  await getReviewById(reviewId);

  return reviewRepository.updateById(
    reviewId,
    {
      status,
      moderationReason:
        moderationReason?.trim() || null,
      moderatedAt: new Date(),
    }
  );
};

const addVendorResponse = async (
  reviewId,
  userId,
  response
) => {
  if (
    !response ||
    !response.trim()
  ) {
    throw new AppError(
      "Vendor response is required",
      400,
      "VENDOR_RESPONSE_REQUIRED"
    );
  }

  const review =
    await getReviewById(reviewId);

  const product =
    await getActiveProduct(
      review.productId
    );

  const Vendor =
    require("../models/Vendor");

  const vendor =
    await Vendor.findOne({
      userId,
      isActive: true,
      deletedAt: null,
    });

  const productVendorId = (product.vendorId?._id || product.vendorId)?.toString();

  if (
    !vendor ||
    productVendorId !==
      vendor._id.toString()
  ) {
    throw new AppError(
      "You are not allowed to respond to this review",
      403,
      "REVIEW_VENDOR_ACCESS_DENIED"
    );
  }

  return reviewRepository.updateById(
    reviewId,
    {
      vendorResponse:
        response.trim(),
      vendorRespondedAt:
        new Date(),
    }
  );
};

const markHelpful = async (
  reviewId,
  userId = null
) => {
  validateObjectId(
    reviewId,
    "review ID"
  );

  const Review = require("../models/Review");
  const Customer = require("../models/Customer");

  let customer = null;
  if (userId) {
    customer = await Customer.findOne({ userId });
  }

  if (customer) {
    // Idempotent check: if already upvoted, return current review without duplicate increment
    const existingVote = await Review.findOne({
      _id: reviewId,
      helpfulVoters: customer._id,
    });

    if (existingVote) {
      return existingVote;
    }

    // Atomically record voter and increment helpfulCount
    const updated = await Review.findOneAndUpdate(
      {
        _id: reviewId,
        helpfulVoters: { $ne: customer._id },
      },
      {
        $addToSet: { helpfulVoters: customer._id },
        $inc: { helpfulCount: 1 },
      },
      { new: true }
    );

    if (updated) {
      return updated;
    }
  }

  const review =
    await reviewRepository.incrementHelpfulCount(
      reviewId
    );

  if (!review) {
    throw new AppError(
      "Review not found",
      404,
      "REVIEW_NOT_FOUND"
    );
  }

  return review;
};

const Product = require("../models/Product");
const { resolveApprovedVendor } = require("../middlewares/vendor.middleware");
const { encodeSecureId } = require("../utils/secure-id.util");

const getMyVendorReviews = async ({ userId, query = {} }) => {
  const vendor = await resolveApprovedVendor(userId);

  const vendorProducts = await Product.find({
    vendorId: vendor._id,
    deletedAt: null,
  }).select("_id title").lean();
  const productIds = vendorProducts.map((p) => p._id);
  const productMap = new Map(vendorProducts.map((p) => [p._id.toString(), p]));

  if (productIds.length === 0) {
    return { items: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } };
  }

  const safePage = Math.max(Number(query.page) || 1, 1);
  const safeLimit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
  const skip = (safePage - 1) * safeLimit;

  const filter = { productId: { $in: productIds } };
  if (query.rating) {
    filter.rating = Number(query.rating);
  }

  const total = await Review.countDocuments(filter);
  const reviews = await Review.find(filter)
    .populate("customerId", "userId")
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(safeLimit)
    .lean();

  const items = reviews.map((r) => {
    const product = productMap.get(r.productId?.toString());
    return {
      _id: r._id,
      secureId: encodeSecureId("review", r._id),
      product: {
        _id: r.productId,
        secureId: encodeSecureId("product", r.productId),
        title: product?.title || "Product",
      },
      rating: r.rating,
      title: r.title,
      comment: r.comment,
      status: r.status,
      vendorResponse: r.vendorResponse,
      helpfulCount: r.helpfulCount,
      isVerifiedPurchase: r.isVerifiedPurchase,
      createdAt: r.createdAt,
    };
  });

  return {
    items,
    meta: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    },
  };
};

const listAllReviews = async ({ page = 1, limit = 20, status, rating, search } = {}) => {
  const safePage = Math.max(Number(page) || 1, 1);
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const skip = (safePage - 1) * safeLimit;

  const filter = {};
  if (status) filter.status = status;
  if (rating) filter.rating = Number(rating);
  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "i");
    filter.$or = [
      { title: regex },
      { comment: regex },
    ];
  }

  const [reviews, total] = await Promise.all([
    Review.find(filter)
      .populate("productId", "title slug sku")
      .populate({
        path: "customerId",
        select: "userId",
        populate: { path: "userId", select: "firstName lastName email" },
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    Review.countDocuments(filter),
  ]);

  return {
    items: reviews,
    meta: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    },
  };
};

module.exports = {
  createReview,
  getReviewById,
  getProductReviews,
  updateReview,
  moderateReview,
  addVendorResponse,
  markHelpful,
  getMyVendorReviews,
  listAllReviews,
};

