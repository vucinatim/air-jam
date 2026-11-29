import { z } from "zod";

export const stagePictureRequestSchema = z
  .object({
    type: z.literal("AIRJAM_STAGE_PICTURE"),
    requestId: z.string().min(1).max(128),
  })
  .strict();

export const stagePictureResultSchema = z
  .object({
    type: z.literal("AIRJAM_STAGE_PICTURE_RESULT"),
    requestId: stagePictureRequestSchema.shape.requestId,
    result: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("captured"),
          image: z
            .instanceof(Blob)
            .refine((image) => image.type === "image/jpeg"),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        })
        .strict(),
      z
        .object({
          status: z.literal("unavailable"),
          reason: z.enum([
            "unsupported",
            "surface-unavailable",
            "timeout",
            "busy",
          ]),
          detail: z.string().max(1024).optional(),
        })
        .strict(),
    ]),
  })
  .strict();

export type StagePictureRequest = z.infer<typeof stagePictureRequestSchema>;
export type StagePictureResult = z.infer<typeof stagePictureResultSchema>;
