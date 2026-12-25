import { createPlanner } from './planner.js';

self.onmessage = ({ data }) => {
  try {
    const planner = createPlanner({ ...data.data, foods: new Map(data.data.foods) }, data.targets, data.settings, data.prefs);
    const result = data.action === 'refresh' ? planner.refresh(data.plan, data.lock, data.seed) : planner.plans(data.seed, 3);
    self.postMessage({ id: data.id, result });
  } catch (e) {
    self.postMessage({ id: data.id, error: e.message });
  }
};
