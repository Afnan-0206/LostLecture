import mongoose from 'mongoose';
import Resource from '../models/Resource.js';
import ApiError from './ApiError.js';

export const publicResources = { status: 'approved' };
export const visibilityFilter = (user, includeOwn = true) => {
  if (user?.role === 'admin') return {};
  return user?._id && includeOwn
    ? { $or: [publicResources, { uploadedBy: user._id }] }
    : publicResources;
};

export function visibleResource(id, user) {
  if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(404, 'Resource not found');
  }
  return Resource.findOne({ _id: id, ...visibilityFilter(user) });
}

// Legacy generated Cloudinary URLs bypass application authorization. Hide those
// from all student/public resource representations until reviewed migration.
export function isLegacyExternalUpload(raw) {
  if (raw.filePublicId) return true;
  try {
    const host=new URL(raw.resourceUrl).hostname.toLowerCase();
    return host==="res.cloudinary.com" || /^res-[a-z0-9-]+\.cloudinary\.com$/.test(host);
  } catch {return false;}
}

// Exclude internal storage/AI fields and other users' reaction identities.
export function publicResource(resource) {
  const raw = resource?.toObject ? resource.toObject() : resource;
  if (!raw) return null;
  const fields = ['_id', 'title', 'description', 'subject', 'semester', 'unit', 'isPYQ', 'type', 'tags',
    'resourceUrl', 'fileName', 'uploadedBy', 'status', 'verificationStatus', 'views', 'upvoteCount',
    'isBookmarked', 'hasUpvoted', 'createdAt', 'updatedAt'];
  const result=Object.fromEntries(fields.filter(key => key in raw).map(key => [key, raw[key]]));
  if (isLegacyExternalUpload(raw)) {
    result.resourceUrl="";
    result.downloadAvailable=false;
    result.downloadMessage="This legacy file requires a private storage migration before it can be opened.";
  } else {
    const local=typeof result.resourceUrl==='string' && /^\/uploads\/[A-Za-z0-9_-]+\.(pdf|docx?|pptx?|txt|zip)$/i.test(result.resourceUrl);
    let external=false;
    try {
      const url=new URL(result.resourceUrl);
      external=['http:','https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {}
    result.downloadAvailable=Boolean(local||external);
    if (!result.downloadAvailable) {
      result.resourceUrl="";
      result.downloadMessage="This document URL is invalid or no longer available.";
    }
  }
  return result;
}
