export type MediaAsset = { id: string; name: string; bytes: number; uploadedAt: string };
export type ImageProfile = { width: number; height: number; variants: number[] };
export const maxProjectMedia = 48;
export const responsiveWidths = [480, 960, 1600] as const;
