import multer from 'multer';
import path from 'path';
import fs from 'fs';
import ApiError from '../utils/ApiError.js';
import cloudinary from '../config/cloudinary.js';

// Production storage is an explicit, already mounted private directory. Never
// silently create an ephemeral upload folder when the production mount is missing.
const development = process.env.NODE_ENV !== 'production';
const configured = process.env.PRIVATE_UPLOAD_DIR?.trim();
export const uploadDir = path.resolve(configured || 'uploads');
if (development && !fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, {recursive:true,mode:0o700});
export function uploadStorageReady() {
  if (!development && (!configured || !path.isAbsolute(configured))) return false;
  try {
    const stat=fs.lstatSync(uploadDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    fs.accessSync(uploadDir,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK);
    return true;
  } catch {return false;}
}

// Allowed MIME types
const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'application/zip',
];

export const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (!uploadStorageReady()) return cb(new ApiError(503,"Private upload storage is unavailable."));
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname);
    cb(null, `resource-${uniqueSuffix}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const allowedExts = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.txt', '.zip'];

  if (ALLOWED_MIME_TYPES.includes(file.mimetype) && allowedExts.includes(ext) && ({'.pdf':'application/pdf','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.ppt':'application/vnd.ms-powerpoint','.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation','.txt':'text/plain','.zip':'application/zip'})[ext] === file.mimetype) {
    cb(null, true);
  } else {
    cb(
      new ApiError(
        400,
        'Unsupported file format. Please upload PDF, Word (.doc/.docx), PowerPoint (.ppt/.pptx), or text files.'
      ),
      false
    );
  }
};

export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB max limit
  },
});

/**
 * Safely deletes a temporary uploaded file strictly contained within the controlled upload directory.
 * - Prevents parent traversal (../), deep traversal, and sibling directory bypasses.
 * - Avoids false positives from valid filenames that happen to start with '..'.
 * - Verifies real paths to prevent symlink traversal to external locations.
 * - If target is a symlink pointing inside uploads, unlinks the symlink itself rather than its target.
 * - Never deletes directories or files outside the configured upload directory.
 *
 * @param {string} filePath - Path of the uploaded file to delete.
 * @returns {boolean} - True if file or internal symlink was successfully deleted; false otherwise.
 */
export const safeDeleteUpload = (filePath) => {
  if (!filePath || typeof filePath !== 'string') {
    return false;
  }

  try {
    const resolvedBase = path.resolve(uploadDir);
    const resolvedTarget = path.resolve(filePath);

    // 1. Explicit directory prefix containment barrier recognized by CodeQL (StartsWithDirSanitizer)
    // Ensures resolvedTarget is strictly within uploadDir and prevents sibling directory bypass
    const safeBase = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
    if (!resolvedTarget.startsWith(safeBase)) {
      console.warn(`[Security] Blocked file deletion outside allowed directory: ${filePath}`);
      return false;
    }

    // 2. Lexical containment validation using path.relative()
    const relative = path.relative(resolvedBase, resolvedTarget);
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      relative.startsWith('../') ||
      relative.startsWith('..\\')
    ) {
      console.warn(`[Security] Blocked file deletion outside allowed directory: ${filePath}`);
      return false;
    }

    // Ensure path does not escape base directory via parent traversal segments ('..')
    const segments = relative.split(/[/\\]/);
    if (segments.includes('..')) {
      console.warn(`[Security] Blocked file deletion outside allowed directory: ${filePath}`);
      return false;
    }

    // 3. Check if target exists on disk
    if (!fs.existsSync(resolvedTarget)) {
      return false;
    }

    // 4. Directory deletion protection (inspect target without following symlinks)
    const lstats = fs.lstatSync(resolvedTarget);
    if (lstats.isDirectory()) {
      console.warn(`[Security] Target is a directory, refusing deletion: ${filePath}`);
      return false;
    }

    // 5. Canonical real-path resolution to prevent symlink escapes
    const realBase = fs.existsSync(resolvedBase) ? fs.realpathSync(resolvedBase) : resolvedBase;
    const safeRealBase = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
    const realTarget = fs.realpathSync(resolvedTarget);

    if (!realTarget.startsWith(safeRealBase)) {
      console.warn(`[Security] Blocked symlink traversal attempt: ${filePath}`);
      return false;
    }

    const realRelative = path.relative(realBase, realTarget);
    if (
      !realRelative ||
      path.isAbsolute(realRelative) ||
      realRelative === '..' ||
      realRelative.startsWith(`..${path.sep}`) ||
      realRelative.startsWith('../') ||
      realRelative.startsWith('..\\')
    ) {
      console.warn(`[Security] Blocked symlink traversal attempt: ${filePath}`);
      return false;
    }

    const realSegments = realRelative.split(/[/\\]/);
    if (realSegments.includes('..')) {
      console.warn(`[Security] Blocked symlink traversal attempt: ${filePath}`);
      return false;
    }

    // If target is a symlink pointing inside uploadDir, unlink the symlink itself (resolvedTarget)
    // preserving the target file. If it is a regular file, unlinks the file.
    fs.unlinkSync(resolvedTarget);
    return true;
  } catch (err) {
    console.warn(`[File Cleanup Error]: ${err.message}`);
    return false;
  }
};

export const safeDeleteFile = safeDeleteUpload;

// Helper to upload to Cloudinary or use local static URL fallback
export const processFileUpload = async (file, {privateStorage = false} = {}) => {
  if (!file || !file.path) {
    return {
      url: null,
      publicId: null,
      fileName: null,
    };
  }

  if (privateStorage) {
    if (!uploadStorageReady()) throw new ApiError(503,"Private upload storage is unavailable.");
    const extension = path.extname(file.originalname).toLowerCase();
    // Restrict even internal Multer metadata to the configured upload root.
    const resolvedBase = path.resolve(uploadDir);
    const safeBase = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
    const resolvedFile = path.resolve(file.path);
    if (!resolvedFile.startsWith(safeBase)) throw new ApiError(400, 'Invalid upload location.');
    if (!fs.lstatSync(resolvedFile).isFile()) throw new ApiError(400, 'Invalid upload file.');
    const canonicalBase = fs.realpathSync(resolvedBase) + path.sep;
    const canonicalFile = fs.realpathSync(resolvedFile);
    if (!canonicalFile.startsWith(canonicalBase)) throw new ApiError(400, 'Invalid upload location.');
    const fd = fs.openSync(canonicalFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const bytes = Buffer.alloc(8);
    let n;
    let textContent = null;
    try {
      n = fs.readSync(fd, bytes, 0, 8, 0);
      if (extension === '.txt') {
        if (fs.fstatSync(fd).size > 25 * 1024 * 1024) throw new ApiError(400, 'Uploaded text is too large.');
        // Read the same descriptor, not another attacker-controlled path.
        const data = Buffer.alloc(fs.fstatSync(fd).size);
        let offset=0;
        while (offset<data.length) {
          const count=fs.readSync(fd,data,offset,data.length-offset,offset);
          if (!count) throw new ApiError(400,'Incomplete text upload.');
          offset+=count;
        }
        try { textContent = new TextDecoder('utf-8',{fatal:true}).decode(data); } catch { /* invalid UTF-8 */ }
      }
    } finally { fs.closeSync(fd); }
    const zip = bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const ole = bytes.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    const valid = n > 0 && (extension === '.pdf' ? bytes.subarray(0,5).toString() === '%PDF-'
      : ['.doc', '.ppt'].includes(extension) ? ole
      : ['.docx', '.pptx', '.zip'].includes(extension) ? zip
      : extension === '.txt' && textContent !== null && !textContent.includes('\x00'));
    if (!valid) throw new ApiError(400, 'Uploaded file content does not match its extension.');
  }
  const isCloudinaryConfigured =
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET &&
    !process.env.CLOUDINARY_CLOUD_NAME.includes('your_');

  if (isCloudinaryConfigured && !privateStorage) {
    try {
      const result = await cloudinary.uploader.upload(file.path, {
        resource_type: 'auto',
        folder: 'lostlecture_academic_resources',
      });
      // Safely delete temporary local file within allowed upload directory
      safeDeleteUpload(file.path);
      return {
        url: result.secure_url,
        publicId: result.public_id,
        fileName: file.originalname,
      };
    } catch (err) {
      console.warn('[Cloudinary Upload Fallback] Using local file path:', err.message);
    }
  }

  // Local file serving fallback
  const localUrl = `/uploads/${path.basename(file.path)}`;
  return {
    url: localUrl,
    publicId: null,
    fileName: file.originalname,
  };
};

