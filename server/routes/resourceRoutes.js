import express from 'express';
import {
  getResources,
  getResourceById,
  downloadResourceById,
  createResource,
  updateResource,
  deleteResource,
  incrementViewCount,
  toggleUpvote,
  getMyContributions,
} from '../controllers/resourceController.js';
import { getComments, addComment, deleteComment } from '../controllers/commentController.js';
import { getAiSummary, getAiQuiz } from '../controllers/aiController.js';
import { protect, optionalAuth } from '../middleware/authMiddleware.js';
import { upload } from '../middleware/uploadMiddleware.js';

const router = express.Router();

router.route('/')
  .get(optionalAuth, getResources)
  .post(protect, upload.single('file'), createResource);

router.get('/my-contributions', protect, getMyContributions);
router.get('/:id/download', optionalAuth, downloadResourceById);

router.route('/:id')
  .get(optionalAuth, getResourceById)
  .patch(protect, updateResource)
  .delete(protect, deleteResource);

router.post('/:id/view', optionalAuth, incrementViewCount);
router.post('/:id/vote', protect, toggleUpvote);

// Discussion & Doubt comments
router.route('/:id/comments')
  .get(optionalAuth, getComments)
  .post(protect, addComment);

router.delete('/:id/comments/:commentId', protect, deleteComment);

// AI Study Assistant
router.get('/:id/ai-summary', optionalAuth, getAiSummary);
router.get('/:id/ai-quiz', optionalAuth, getAiQuiz);

export default router;
