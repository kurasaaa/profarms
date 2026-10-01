// middleware/upload.js
// ---------------------------------------------------------------------------
// Photo uploads (product photos and delivery-proof photos).
//
// multer keeps the file in memory (max MAX_UPLOAD_BYTES, one file); nothing
// is written anywhere until the route has checked the user is allowed to do
// what they are doing. Then saveImage():
//
//   * looks at the file's actual first bytes to decide what it is -- the
//     browser-supplied type and filename are NOT trusted, so a .html file
//     renamed to .jpg is rejected,
//   * picks the extension from what the bytes say,
//   * generates an unguessable name, and
//   * hands it to lib/storage.js (local disk or S3-compatible storage).
// ---------------------------------------------------------------------------

const crypto = require("crypto");
const multer = require("multer");
const storage = require("../lib/storage");
const { httpError } = require("../lib/http");
const { MAX_UPLOAD_BYTES, ALLOWED_IMAGE_MIME_TYPES } = require("../config");

function memoryUpload(field) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 30, fieldSize: 20 * 1024 },
    fileFilter: (req, file, cb) => {
      // A cheap first filter; the real check is the byte sniffing below.
      if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.mimetype)) {
        return cb(httpError(400, "Only JPG, PNG, WEBP, or GIF images are allowed"));
      }
      cb(null, true);
    }
  }).single(field);
}

// Identify the image format from its signature ("magic bytes").
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.subarray(0, 6).toString("latin1") === "GIF87a" || buf.subarray(0, 6).toString("latin1") === "GIF89a") return "gif";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

// Stores req.file and returns its stable URL ("/uploads/<key>").
async function saveImage(file, prefix) {
  const ext = sniffImage(file.buffer);
  if (!ext) throw httpError(400, "That file is not a JPG, PNG, WEBP, or GIF image");
  const key = `${prefix}_${Date.now()}_${crypto.randomBytes(8).toString("hex")}.${ext}`;
  await storage.get().put(key, file.buffer);
  return `/uploads/${key}`;
}

// Best-effort cleanup when the database write after an upload fails.
async function discardImage(url) {
  const key = typeof url === "string" ? url.replace(/^\/uploads\//, "") : "";
  if (!storage.isValidKey(key)) return;
  try {
    await storage.get().remove(key);
  } catch (err) {
    console.error("[upload] could not remove orphaned file:", err.message);
  }
}

module.exports = {
  uploadListingImage: memoryUpload("image"),
  uploadProofImage: memoryUpload("proof"),
  saveImage,
  discardImage,
  sniffImage
};
