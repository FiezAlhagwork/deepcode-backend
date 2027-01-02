import { z } from "zod";
import { paginationQuerySchema } from "../../utils/pagination.js";

const bilingual = z.object({
  ar: z.string().min(1).max(200, "Must be 200 characters or fewer."),
  en: z.string().min(1).max(200, "Must be 200 characters or fewer."),
});
const bilingualDescription = z.object({
  ar: z.string().min(1).max(2000, "Must be 2000 characters or fewer."),
  en: z.string().min(1).max(2000, "Must be 2000 characters or fewer."),
});
const slugSchema = z
  .string()
  .min(1, "Slug is required.")
  .max(100, "Slug must be 100 characters or fewer.")
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Slug must be lowercase kebab-case.");
const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid id.");
// http/https only: the frontend puts these in <a href>, and a plain URL check
// also accepts `javascript:` and `data:`.
const urlSchema = z
  .url({ protocol: /^https?$/, error: "Must be a valid http or https URL." })
  .max(2000, "URL must be 2000 characters or fewer.");

// `publicId` is optional/unused by the client — it's injected server-side by
// project.multipart.js from Cloudinary's upload result. It must still be
// declared here, though: Zod strips any key not listed in an object schema,
// so omitting it would silently erase it before it ever reaches the
// database, breaking DELETE /api/projects/:id/gallery/:imageId's cleanup.
const galleryItemSchema = z.object({
  image: urlSchema,
  publicId: z.string().max(200).optional(),
  order: z.number(),
});

const linkSchema = z.object({
  type: z.string().min(1).max(50, "Must be 50 characters or fewer."),
  url: urlSchema,
});

// The frontend writes the colors into a style attribute, so only plain
// six-digit hex passes.
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a color like #1a2b3c.");
const taglineSchema = z.string().trim().max(90, "Must be 90 characters or fewer.").default("");

// Always sent whole: a PATCH replaces the saved card, it never merges into it.
const cardSchema = z.object({
  from: hexColorSchema,
  to: hexColorSchema,
  text: z.enum(["light", "dark"]),
  size: z.enum(["wide", "wideReverse", "half", "third"]),
  picture: z.number().int().min(0).default(1),
  focus: z.enum(["top", "center"]).default("top"),
  tagline: z.object({ ar: taglineSchema, en: taglineSchema }).default({ ar: "", en: "" }),
});

export const createProjectSchema = z.object({
  name: bilingual,
  slug: slugSchema,
  description: bilingualDescription,
  coverImage: urlSchema,
  // Server-injected by project.multipart.js, same reason as galleryItemSchema's publicId.
  coverImagePublicId: z.string().max(200).optional(),
  gallery: z.array(galleryItemSchema).optional().default([]),
  links: z.array(linkSchema).optional().default([]),
  category: objectIdSchema,
  status: z.enum(["draft", "published"]).optional().default("draft"),
  // coerce: multipart/form-data always delivers this as a string.
  order: z.coerce.number().optional().default(0),
  card: cardSchema.optional(),
});

// PATCH semantics: every field optional. No `gallery` here — new gallery
// files travel on req.newGalleryItems (see project.multipart.js), which is
// also why the "body must not be empty" check lives in
// project.service.js#updateProject instead of a .refine() here: a PATCH that
// only uploads gallery images has an empty body but is still a real update.
export const updateProjectSchema = z.object({
  name: bilingual.optional(),
  slug: slugSchema.optional(),
  description: bilingualDescription.optional(),
  coverImage: urlSchema.optional(),
  coverImagePublicId: z.string().max(200).optional(),
  links: z.array(linkSchema).optional(),
  category: objectIdSchema.optional(),
  status: z.enum(["draft", "published"]).optional(),
  order: z.coerce.number().optional(),
  card: cardSchema.optional(),
});

export const projectIdParamSchema = z.object({ id: objectIdSchema });

export const projectGalleryParamSchema = z.object({
  id: objectIdSchema,
  imageId: objectIdSchema,
});

// GET /api/projects — pagination plus optional filters. `status` is only
// ever honored for a caller who can already see drafts (checked in
// project.controller.js) — a public caller passing ?status=draft must never
// be able to see unpublished content just by asking for it.
export const listProjectsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).optional(),
  status: z.enum(["draft", "published"]).optional(),
  category: objectIdSchema.optional(),
});

// No Zod schema for the `:id` route param on GET /api/projects/:id — its
// shape (ObjectId vs. slug) is exactly what decides which field to match
// against in the controller, and a value matching neither simply falls
// through the natural findOne(...) -> null -> 404 flow, so validating it
// here would only add ceremony.
