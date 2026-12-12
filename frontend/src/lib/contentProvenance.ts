export type TextSourceType = "unknown" | "human" | "ai_generated";

export type ImageSourceType =
  | "unknown"
  | "original_photo"
  | "ai_model_real_product"
  | "ai_edited_composite";

export interface ImageProvenanceEntry {
  url: string;
  sourceType: ImageSourceType;
  digitalSourceTypeUri?: string;
  metadataVerified?: boolean;
  productAccuracyVerified?: boolean;
  verifiedAt?: string;
}

export const IPTC_DIGITAL_SOURCE_URIS: Record<Exclude<ImageSourceType, "unknown">, string> = {
  original_photo: "http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture",
  ai_model_real_product: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
  ai_edited_composite:
    "http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia",
};

export const TEXT_SOURCE_OPTIONS: { value: TextSourceType; label: string; hint: string }[] = [
  {
    value: "unknown",
    label: "Unknown / Unclassified",
    hint: "Legacy or unclassified text. Emits standard feed tags with an admin compliance warning.",
  },
  {
    value: "human",
    label: "Human-written",
    hint: "Written by a human without generative AI. Emits standard <g:title> / <g:description>.",
  },
  {
    value: "ai_generated",
    label: "AI-generated (reviewed for accuracy)",
    hint: "Generated or drafted by AI (even after manual review). Emits <g:structured_title> / <g:structured_description> with trained_algorithmic_media.",
  },
];

export const IMAGE_SOURCE_OPTIONS: { value: ImageSourceType; label: string; hint: string }[] = [
  {
    value: "unknown",
    label: "Unknown / Unclassified",
    hint: "Not classified yet. No IPTC DigitalSourceType metadata is injected.",
  },
  {
    value: "original_photo",
    label: "Original product photograph",
    hint: "Direct camera/studio photo of the physical garment (IPTC: digitalCapture).",
  },
  {
    value: "ai_model_real_product",
    label: "AI-generated model wearing actual product",
    hint: "Real garment showcased on a generative AI fashion model (IPTC: trainedAlgorithmicMedia).",
  },
  {
    value: "ai_edited_composite",
    label: "AI-edited photograph or composite",
    hint: "Real photograph modified or composited using generative AI (IPTC: compositeWithTrainedAlgorithmicMedia).",
  },
];

export function getDigitalSourceUri(sourceType?: ImageSourceType): string | undefined {
  if (!sourceType || sourceType === "unknown") return undefined;
  return IPTC_DIGITAL_SOURCE_URIS[sourceType];
}
