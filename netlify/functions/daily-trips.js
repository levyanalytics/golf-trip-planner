import { getDatabase } from '@netlify/database';
import { runDailyJobs } from '../../packages/server/src/trips.js';
import { sendTripEmails } from '../../packages/server/src/email.js';

// Daily trip jobs at 9 AM Central: the 7-day itinerary email, then deleting
// trips more than 30 days past their end. See runDailyJobs in trips.js.
//
// Netlify schedules run in UTC, and 9 AM Central is 15:00 UTC in winter and
// 14:00 UTC in summer, so this runs at both and only works at 9 AM Chicago time.
// Scheduled functions only run on the published (live) deploy.

const SITE = 'https://fourball.levyanalytics.com';

export default async () => {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  if (hour !== 9) return;
  const db = getDatabase();
  const out = await runDailyJobs(db, { origin: SITE, send: (tripId, messages) => sendTripEmails(db, tripId, messages) });
  console.log('daily trip jobs', JSON.stringify(out));
};

export const config = { schedule: '0 14,15 * * *' };
