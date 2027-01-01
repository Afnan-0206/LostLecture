import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';
import Resource from '../models/Resource.js';
import Subject from '../models/Subject.js';
import Bookmark from '../models/Bookmark.js';
import ApiError from '../utils/ApiError.js';
import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import { publicResource, publicResources, visibilityFilter, visibleResource, isLegacyExternalUpload } from '../utils/resourceVisibility.js';
import { processFileUpload, safeDeleteUpload, uploadDir, uploadStorageReady } from '../middleware/uploadMiddleware.js';

// Helper to escape user-provided strings before constructing regular expressions
export const escapeRegex = (str) => {
  if (typeof str !== 'string') return '';
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

function validExternalUrl(value) {
  try {
    const url = new URL(value);
    return typeof value === 'string' && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

const ALLOWED_RESOURCE_TYPES = [
  'PDF',
  'PPT',
  'DOC',
  'DOCX',
  'Notes',
  'Assignment',
  'Reference Link',
  'Other',
];

// @desc    Get resources with search, filters & pagination
// @route   GET /api/resources
// @access  Public
export const getResources = asyncHandler(async (req, res) => {
  const {
    search,
    subject,
    semester,
    unit,
    isPYQ,
    type,
    tags,
    sort = 'newest',
    page = 1,
    limit = 9,
    allStatus,
  } = req.query;

  const query = {};

  // Status filtering: Public only sees approved. Admin can view all if requested
  if (allStatus === 'true' && req.user && req.user.role === 'admin') {
    // Admin can query any status or all
  } else {
    query.status = 'approved';
  }

  // Validate subject ID to prevent operator injection
  if (subject && typeof subject === 'string') {
    const trimmedSubject = subject.trim();
    if (mongoose.Types.ObjectId.isValid(trimmedSubject)) {
      query.subject = new mongoose.Types.ObjectId(trimmedSubject);
    } else {
      query.subject = null; // Unmatchable invalid format
    }
  }

  // Validate numeric semester strictly (reject strings like "2abc")
  if (semester !== undefined && semester !== '') {
    if (typeof semester === 'number' || (typeof semester === 'string' && /^\d+$/.test(semester.trim()))) {
      const semNum = Number(semester);
      if (semNum >= 1 && semNum <= 12) {
        query.semester = semNum;
      }
    }
  }

  // Validate numeric unit strictly (reject strings like "2abc")
  if (unit !== undefined && unit !== '') {
    if (typeof unit === 'number' || (typeof unit === 'string' && /^\d+$/.test(unit.trim()))) {
      const unitNum = Number(unit);
      if (unitNum >= 1 && unitNum <= 10) {
        query.unit = unitNum;
      }
    }
  }

  // Strict boolean validation for isPYQ
  if (isPYQ === 'true' || isPYQ === true) {
    query.isPYQ = true;
  } else if (isPYQ === 'false' || isPYQ === false) {
    query.isPYQ = false;
  }

  // Strict allowlist for resource type
  if (type && typeof type === 'string' && ALLOWED_RESOURCE_TYPES.includes(type.trim())) {
    query.type = type.trim();
  }

  // Tag validation (ensuring tags are strings only, rejecting operator objects)
  if (tags) {
    let rawTags = [];
    if (typeof tags === 'string') {
      rawTags = tags.split(',').map((t) => t.trim());
    } else if (Array.isArray(tags)) {
      rawTags = tags.filter((t) => typeof t === 'string').map((t) => t.trim());
    }
    const cleanTags = rawTags.filter((t) => typeof t === 'string' && t.length > 0);
    if (cleanTags.length > 0) {
      query.tags = { $in: cleanTags };
    }
  }

  // Search logic with escaped regex to prevent ReDoS and regex operator injection
  if (search && typeof search === 'string') {
    const s = search.trim();
    if (s.length > 0) {
      const escaped = escapeRegex(s);
      const searchRegex = { $regex: escaped, $options: 'i' };

      // Check if search matches any subject code or name
      const matchingSubjects = await Subject.find({
        $or: [{ code: searchRegex }, { name: searchRegex }],
      }).select('_id');

      const subjectIds = matchingSubjects.map((sub) => sub._id);

      query.$or = [
        { title: searchRegex },
        { description: searchRegex },
        { tags: searchRegex },
        ...(subjectIds.length > 0 ? [{ subject: { $in: subjectIds } }] : []),
      ];
    }
  }

  // Sorting allowlist
  let sortOption = { createdAt: -1 };
  if (typeof sort === 'string') {
    if (sort === 'popular') {
      sortOption = { views: -1, createdAt: -1 };
    } else if (sort === 'upvotes') {
      sortOption = { upvoteCount: -1, createdAt: -1 };
    } else if (sort === 'oldest') {
      sortOption = { createdAt: 1 };
    }
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 9));
  const skip = (pageNum - 1) * limitNum;

  const [totalResources, resources] = await Promise.all([
    Resource.countDocuments(query),
    Resource.find(query)
      .populate('subject', 'name code semester')
      .populate('uploadedBy', 'name role')
      .sort(sortOption)
      .skip(skip)
      .limit(limitNum)
      .lean(),
  ]);

  // Check bookmarks and upvotes for logged in user
  let bookmarkedIds = new Set();
  let userIdStr = req.user ? req.user._id.toString() : null;

  if (req.user) {
    const userBookmarks = await Bookmark.find({ user: req.user._id }).select('resource');
    bookmarkedIds = new Set(userBookmarks.map((b) => b.resource.toString()));
  }

  const enhancedResources = resources.map((r) => {
    const upvotesArr = r.upvotes || [];
    return {
      ...publicResource(r),
      isBookmarked: bookmarkedIds.has(r._id.toString()),
      hasUpvoted: userIdStr ? upvotesArr.some((uid) => uid.toString() === userIdStr) : false,
      upvoteCount: r.upvoteCount || upvotesArr.length || 0,
    };
  });

  const pages = Math.ceil(totalResources / limitNum) || 1;

  res.status(200).json(
    new ApiResponse(
      200,
      {
        resources: enhancedResources,
        pagination: {
          total: totalResources,
          page: pageNum,
          pages,
          limit: limitNum,
        },
        totalResources,
      },
      'Resources retrieved successfully'
    )
  );
});

// @desc    Get single resource by ID
// @route   GET /api/resources/:id
// @access  Public
export const getResourceById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!id || typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id.trim())) {
    throw new ApiError(400, 'Invalid resource identifier format');
  }

  const resource = await visibleResource(id.trim(), req.user)
    .populate('subject', 'name code semester description')
    .populate('uploadedBy', 'name role');

  if (!resource) {
    throw new ApiError(404, 'Resource not found');
  }

  let isBookmarked = false;
  let hasUpvoted = false;

  if (req.user) {
    const [bookmark, userUpvote] = await Promise.all([
      Bookmark.findOne({ user: req.user._id, resource: resource._id }),
      Resource.findOne({ _id: resource._id, upvotes: req.user._id }),
    ]);
    isBookmarked = !!bookmark;
    hasUpvoted = !!userUpvote;
  }

  const data = publicResource(resource);
  data.isBookmarked = isBookmarked;
  data.hasUpvoted = hasUpvoted;
  data.upvoteCount = resource.upvoteCount || resource.upvotes?.length || 0;

  res.status(200).json(new ApiResponse(200, data, 'Resource details'));
});

// @desc    Create new academic resource
// @route   POST /api/resources
// @access  Private
export const createResource = asyncHandler(async (req, res) => {
  let persisted = false;
  try {
  const { title, description, subject, semester, unit, isPYQ, type, tags, resourceUrl } = req.body;

  // Validate subject ID is a valid string ObjectId to prevent operator injection
  if (!subject || typeof subject !== 'string' || !mongoose.Types.ObjectId.isValid(subject.trim())) {
    throw new ApiError(400, 'Invalid or missing Subject ID format.');
  }

  const cleanSubjectId = subject.trim();
  const subjectDoc = await Subject.findById(cleanSubjectId);
  if (!subjectDoc) {
    throw new ApiError(404, 'Selected subject does not exist');
  }

  let finalUrl = resourceUrl;
  let filePublicId = null;
  let fileName = null;

  // Handle file upload if present
  if (req.file) {
    const uploadResult = await processFileUpload(req.file, { privateStorage: true });
    finalUrl = uploadResult.url;
    filePublicId = uploadResult.publicId;
    fileName = uploadResult.fileName;
  }

  if (!req.file && finalUrl && !validExternalUrl(finalUrl)) throw new ApiError(400, 'Use a valid HTTP or HTTPS resource URL.');
  if (!finalUrl) {
    throw new ApiError(400, 'Please provide an external resource URL or upload a file.');
  }

  // Parse and sanitize tags
  let tagArray = [];
  if (tags) {
    if (typeof tags === 'string') {
      tagArray = tags.split(',').map((t) => t.trim()).filter(Boolean);
    } else if (Array.isArray(tags)) {
      tagArray = tags.filter((t) => typeof t === 'string').map((t) => t.trim()).filter(Boolean);
    }
  }

  // Validate resource type against allowlist
  const cleanType =
    typeof type === 'string' && ALLOWED_RESOURCE_TYPES.includes(type.trim())
      ? type.trim()
      : 'Other';

  // Security Rule: Admins publish directly; students require moderation
  const isDirectPublish = req.user.role === 'admin';
  const status = isDirectPublish ? 'approved' : 'pending';

  const resource = await Resource.create({
    title: typeof title === 'string' ? title.trim() : '',
    description: typeof description === 'string' ? description.trim() : '',
    subject: new mongoose.Types.ObjectId(cleanSubjectId),
    semester: Number(semester) || 1,
    unit: unit ? Number(unit) : null,
    isPYQ: isPYQ === 'true' || isPYQ === true,
    type: cleanType,
    tags: tagArray,
    resourceUrl: finalUrl,
    filePublicId,
    fileName,
    uploadedBy: req.user._id,
    status,
    verificationStatus: isDirectPublish ? 'verified' : 'unverified',
    views: 0,
    upvotes: [],
    upvoteCount: 0,
  });

  persisted = true;
  const populated = await Resource.findById(resource._id)
    .populate('subject', 'name code semester')
    .populate('uploadedBy', 'name role');

  res.status(201).json(
    new ApiResponse(
      201,
      publicResource(populated),
      isDirectPublish
        ? 'Resource uploaded and published directly!'
        : 'Resource submitted successfully! Awaiting administrator review.'
    )
  );
  } catch (error) {
    if (!persisted && req.file?.path) safeDeleteUpload(req.file.path);
    throw error;
  }
});

// @desc    Update resource details
// @route   PATCH /api/resources/:id
// @access  Private (Owner or Admin)
export const updateResource = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!id || typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id.trim())) {
    throw new ApiError(400, 'Invalid resource identifier format');
  }

  const resource = await visibleResource(id.trim(), req.user);
  if (!resource) {
    throw new ApiError(404, 'Resource not found');
  }

  const isOwner = resource.uploadedBy.toString() === req.user._id.toString();
  const isAdmin = req.user.role === 'admin';

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, 'You are not authorized to update this resource.');
  }

  const previousLocalUpload=localUploadName(resource.resourceUrl);
  const previousUrl=resource.resourceUrl;
  const {
    title,
    description,
    subject,
    semester,
    unit,
    isPYQ,
    type,
    tags,
    resourceUrl,
    verificationStatus,
    status,
  } = req.body;

  if (title && typeof title === 'string') resource.title = title.trim();
  if (description !== undefined && typeof description === 'string') resource.description = description.trim();
  if (subject) {
    if (typeof subject !== 'string' || !mongoose.Types.ObjectId.isValid(subject.trim())) {
      throw new ApiError(400, 'Invalid Subject ID format');
    }
    const cleanSubId = subject.trim();
    const subjectExists = await Subject.findById(cleanSubId);
    if (!subjectExists) {
      throw new ApiError(404, 'Selected subject does not exist');
    }
    resource.subject = new mongoose.Types.ObjectId(cleanSubId);
  }
  if (semester) resource.semester = Number(semester);
  if (unit !== undefined) resource.unit = unit ? Number(unit) : null;
  if (isPYQ !== undefined) resource.isPYQ = Boolean(isPYQ);
  if (type && typeof type === 'string' && ALLOWED_RESOURCE_TYPES.includes(type.trim())) {
    resource.type = type.trim();
  }
  if (resourceUrl && typeof resourceUrl === 'string' && resourceUrl !== resource.resourceUrl) {
    if (!validExternalUrl(resourceUrl)) throw new ApiError(400, 'Use a valid HTTP or HTTPS resource URL.');
    resource.resourceUrl = resourceUrl.trim();
    resource.filePublicId = null;
    resource.fileName = null;
  }

  if (tags) {
    if (typeof tags === 'string') {
      resource.tags = tags.split(',').map((t) => t.trim()).filter(Boolean);
    } else if (Array.isArray(tags)) {
      resource.tags = tags.filter((t) => typeof t === 'string').map((t) => t.trim()).filter(Boolean);
    }
  }

  // Only admin can change status and verificationStatus
  if (isAdmin) {
    if (status && typeof status === 'string') resource.status = status;
    if (verificationStatus && typeof verificationStatus === 'string') resource.verificationStatus = verificationStatus;
  }

  // Edits to student material need moderation again.
  if (!isAdmin) { resource.status = 'pending'; resource.verificationStatus = 'unverified'; }
  const updated = await resource.save();
  if (previousLocalUpload && updated.resourceUrl !== previousUrl && !(await Resource.exists({resourceUrl:previousUrl}))) {
    safeDeleteUpload(path.join(uploadDir,previousLocalUpload));
  }
  const populated = await Resource.findById(updated._id)
    .populate('subject', 'name code semester')
    .populate('uploadedBy', 'name role');

  res.status(200).json(new ApiResponse(200, publicResource(populated), 'Resource updated successfully'));
});

// @desc    Delete resource
// @route   DELETE /api/resources/:id
// @access  Private (Owner or Admin)
export const deleteResource = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!id || typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id.trim())) {
    throw new ApiError(400, 'Invalid resource identifier format');
  }

  const resource = await visibleResource(id.trim(), req.user);
  if (!resource) {
    throw new ApiError(404, 'Resource not found');
  }

  const isOwner = resource.uploadedBy.toString() === req.user._id.toString();
  const isAdmin = req.user.role === 'admin';

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, 'You are not authorized to delete this resource.');
  }

  await Promise.all([
    Bookmark.deleteMany({ resource: resource._id }),
    resource.deleteOne(),
  ]);
  if (localUploadName(resource.resourceUrl) && !(await Resource.exists({resourceUrl: resource.resourceUrl}))) {
    safeDeleteUpload(path.join(uploadDir, localUploadName(resource.resourceUrl)));
  }

  res.status(200).json(new ApiResponse(200, null, 'Resource deleted successfully'));
});

// @desc    Increment resource view count
// @route   POST /api/resources/:id/view
// @access  Public
export const incrementViewCount = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!id || typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id.trim())) {
    throw new ApiError(400, 'Invalid resource identifier format');
  }

  const resource = await Resource.findOneAndUpdate(
    { _id: id.trim(), ...visibilityFilter(req.user) },
    { $inc: { views: 1 } },
    { new: true }
  ).select('views');

  if (!resource) {
    throw new ApiError(404, 'Resource not found');
  }

  res.status(200).json(new ApiResponse(200, { views: resource.views }, 'View count updated'));
});

// @desc    Toggle helpfulness upvote on a resource
// @route   POST /api/resources/:id/vote
// @access  Private
export const toggleUpvote = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!id || typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id.trim())) {
    throw new ApiError(400, 'Invalid resource identifier format');
  }

  const resource = await visibleResource(id.trim(), req.user);
  if (!resource) {
    throw new ApiError(404, 'Resource not found');
  }

  const userId = req.user._id;
  const alreadyUpvoted = resource.upvotes.some((uid) => uid.toString() === userId.toString());

  if (alreadyUpvoted) {
    // Remove upvote
    resource.upvotes = resource.upvotes.filter((uid) => uid.toString() !== userId.toString());
    resource.upvoteCount = Math.max(0, resource.upvotes.length);
  } else {
    // Add upvote
    resource.upvotes.push(userId);
    resource.upvoteCount = resource.upvotes.length;
  }

  await resource.save();

  res.status(200).json(
    new ApiResponse(
      200,
      {
        hasUpvoted: !alreadyUpvoted,
        upvoteCount: resource.upvoteCount,
      },
      !alreadyUpvoted ? 'Marked as helpful' : 'Upvote removed'
    )
  );
});

// @desc    Get contributions submitted by current user
// @route   GET /api/resources/my-contributions
// @access  Private
export const getMyContributions = asyncHandler(async (req, res) => {
  const contributions = await Resource.find({ uploadedBy: req.user._id })
    .populate('subject', 'name code semester')
    .sort({ createdAt: -1 });

  res.status(200).json(new ApiResponse(200, contributions.map(publicResource), 'My contributions'));
});

// Private local file delivery; only approved or owner/admin resources are visible.
// Never serve files from unrecognized paths or symlinks.
function localUploadName(url) {
  const match = typeof url === 'string' && /^\/uploads\/([A-Za-z0-9_-]+\.(?:pdf|docx?|pptx?|txt|zip))$/i.exec(url);
  return match ? match[1] : null;
}
export const downloadResourceFile = asyncHandler(async (req, res) => {
  const name = localUploadName('/uploads/' + req.params.filename);
  if (!name) throw new ApiError(404, 'File not found');
  const resource = await Resource.findOne({resourceUrl:'/uploads/' + name, ...visibilityFilter(req.user)}).select('fileName filePublicId resourceUrl');
  if (!resource || isLegacyExternalUpload(resource)) throw new ApiError(404,'File not found');
  if (!uploadStorageReady()) throw new ApiError(503,'Private upload storage is unavailable.');
  const root = path.resolve(uploadDir);
  const safeRoot = root.endsWith(path.sep) ? root : root + path.sep;
  const file = path.resolve(root,name);
  if (!file.startsWith(safeRoot)) throw new ApiError(404,'File not found');
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) throw new ApiError(404, 'File not found');
  const realRoot = fs.realpathSync(root) + path.sep;
  const realFile = fs.realpathSync(file);
  if (!realFile.startsWith(realRoot)) throw new ApiError(404, 'File not found');
  res.set('Cache-Control','private, no-store');
  res.set('X-Content-Type-Options','nosniff');
  res.download(realFile,resource.fileName || name);
});

export const downloadResourceById = asyncHandler(async (req,res,next) => {
  const resource=await visibleResource(req.params.id,req.user);
  if (!resource || isLegacyExternalUpload(resource)) throw new ApiError(404,'File not found');
  const filename=localUploadName(resource.resourceUrl);
  if (!filename) throw new ApiError(404,'File not found');
  req.params.filename=filename;
  return downloadResourceFile(req,res,next);
});
