// A product photo for lists and grids: the small resized copy first, and the
// original if the resized one can't be served (so a photo never goes blank).
import React, { useState } from "react";
import { toProxiedUrl, thumbUrl } from "./utils/mediaUrl";

export default function ShopThumb({ src, width = 480, alt = "", className = "", priority = false, ...rest }) {
  const original = toProxiedUrl(src);
  const small = thumbUrl(src, width);
  const [useOriginal, setUseOriginal] = useState(false);
  if (!src) return null;
  return (
    <img src={useOriginal ? original : small} alt={alt} className={className}
      loading={priority ? "eager" : "lazy"} decoding="async" fetchpriority={priority ? "high" : undefined}
      onError={() => { if (!useOriginal) setUseOriginal(true); }} {...rest} />
  );
}
