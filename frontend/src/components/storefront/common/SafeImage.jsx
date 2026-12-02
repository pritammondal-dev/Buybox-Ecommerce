"use client";

import React, { useState, useEffect } from "react";
import {
  DEFAULT_PRODUCT_IMAGE,
  resolveSafeImageUrl,
} from "../../../utils/product-image.util.js";

/**
 * Reusable Storefront SafeImage Component
 *
 * Prevents broken image icons, layout shifts, and Chrome ORB errors by:
 * 1. Normalizing missing, invalid, or unreliable external placeholder URLs to local assets.
 * 2. Handling runtime network/ORB load failures via deterministic onError fallback.
 * 3. Preserving all valid vendor-uploaded (/uploads/, S3, R2, CDN) image URLs.
 */
export function SafeImage({
  src,
  fallbackSrc = DEFAULT_PRODUCT_IMAGE,
  alt = "Buybox product image",
  className = "",
  onError,
  ...props
}) {
  const resolvedInitial = resolveSafeImageUrl(src, fallbackSrc);
  const [imgSrc, setImgSrc] = useState(resolvedInitial);
  const [hasErrored, setHasErrored] = useState(false);

  useEffect(() => {
    setImgSrc(resolveSafeImageUrl(src, fallbackSrc));
    setHasErrored(false);
  }, [src, fallbackSrc]);

  const handleError = (event) => {
    if (!hasErrored && imgSrc !== fallbackSrc) {
      setHasErrored(true);
      setImgSrc(fallbackSrc);
    }
    if (typeof onError === "function") {
      onError(event);
    }
  };

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={imgSrc}
      alt={alt}
      className={className}
      onError={handleError}
      {...props}
    />
  );
}

export default SafeImage;
