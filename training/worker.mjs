// One thread of the training. It shares the agent's weights with the main thread and does as it is told.
import { parentPort, workerData } from 'node:worker_threads';
import { GlideEnv, playRide } from './env.js';
import { Learner } from './ppo.js';
import { Policy } from './policy.js';

const { shared, gradients, rides, seed, settings } = workerData;
const policy = new Policy(shared), env = new GlideEnv({ settings: settings.game });
let learner = null;

const jobs = {
  collect: () => (learner ??= new Learner({ policy, gradients: new Float32Array(gradients), rides, seed, settings })).collect(),
  shuffle: () => learner.shuffle(),
  learn: (job) => learner.learn(job),
  /** Plays the given lands without any luck involved, always taking the likeliest action. */
  test: ({ lands, record }) => lands.map((land) => playRide(env, land, (seen) => policy.act(seen), { record: record.includes(land) })),
};

parentPort.on('message', ({ job, ...rest }) => parentPort.postMessage(jobs[job](rest)));
