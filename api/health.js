import { healthPayload } from '../packages/server/src/flightHandler.js';

export default function handler(req, res) {
  return res.status(200).json(healthPayload());
}
