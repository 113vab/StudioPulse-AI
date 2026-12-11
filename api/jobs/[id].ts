import { globalJobQueue } from '../_core/jobs/jobQueue.ts';
import { ApiError, withApiGateway } from '../_core/security/gateway.ts';
import { toPublicJobProjection } from '../_core/security/projections.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    rateLimitBucket: 'inspect'
  },
  async (ctx) => {
    const rawId = ctx.query.id;
    const jobId = Array.isArray(rawId) ? rawId[0] : rawId;

    if (!jobId || !/^[A-Za-z0-9_-]{4,64}$/.test(jobId)) {
      throw new ApiError(400, 'INVALID_JOB_ID', 'A valid job ID is required.');
    }

    const job = globalJobQueue.getJob(jobId);
    if (!job) {
      throw new ApiError(404, 'JOB_NOT_FOUND', `Job "${jobId}" was not found.`);
    }

    return {
      status: 200,
      body: {
        job: toPublicJobProjection(job)
      }
    };
  }
);
