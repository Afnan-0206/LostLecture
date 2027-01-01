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

// Exclude internal storage/AI fields and other users' reaction identities.
export function publicResource(resource) {
  const raw = resource?.toObject ? resource.toObject() : resource;
  if (!raw) return null;
  const fields = ['_id', 'title', 'description', 'subject', 'semester', 'unit', 'isPYQ', 'type', 'tags',
    'resourceUrl', 'fileName', 'uploadedBy', 'status', 'verificationStatus', 'views', 'upvoteCount',
    'isBookmarked', 'hasUpvoted', 'createdAt', 'updatedAt'];
  return Object.fromEntries(fields.filter(key => key in raw).map(key => [key, raw[key]]));
}
