// Trip cost estimation. Every number here is a MODEL unless a live provider
// supplied it; `source` on each line says which. Section 5 swaps these out.

/** Green fee band from composite score + access type. */
export function estimateGreenFee(course, monthIndex, destination) {
  const base =
    course.score >= 95 ? 525 :
    course.score >= 90 ? 340 :
    course.score >= 85 ? 235 :
    course.score >= 80 ? 165 :
    course.score >= 75 ? 120 :
    course.score >= 70 ? 85 : 60;
  const accessMult = { resort: 1.15, public: 1.0, semi: 1.05, private: 1.3 }[course.access] ?? 1;
  // Peak-season premium when the month sits inside the destination's season.
  const peak = destination?.seasonMonths?.includes(monthIndex) ? 1.0 : 0.72;
  return Math.round(base * accessMult * peak);
}

/** Nightly lodging from the destination's quality inventory depth. */
export function estimateNightlyRate(destination, monthIndex) {
  const q = destination.lodgingSeed?.quality4Plus ?? 0;
  const depth = q >= 80 ? 265 : q >= 40 ? 240 : q >= 20 ? 215 : q >= 8 ? 195 : 170;
  const peak = destination.seasonMonths?.includes(monthIndex) ? 1.0 : 0.78;
  const resortTax = 1.14;
  return Math.round(depth * peak * resortTax);
}

/**
 * Distance-banded round-trip airfare. Loyalty status does not change fare,
 * but elite status materially changes the ancillary spend (bags, seats) and
 * upgrade odds, so it is applied there rather than to the base fare.
 */
export function estimateAirfare(originAirport, destAirport, miles, loyalty = {}) {
  if (!originAirport || !destAirport) return null;
  if (originAirport.iata === destAirport.iata) return 0;
  const base =
    miles < 300 ? 210 :
    miles < 700 ? 265 :
    miles < 1200 ? 315 :
    miles < 2000 ? 385 :
    miles < 3000 ? 455 : 620;
  // Small-market origin/destination premium.
  const thin = (ap) => (ap.tier === 'N' ? 1.18 : ap.tier === 'S' ? 1.07 : 1.0);
  let fare = base * thin(originAirport) * thin(destAirport);
  const bagFee = loyalty.airlineStatus && loyalty.airlineStatus !== 'none' ? 0 : 70;
  return Math.round(fare + bagFee);
}

export function hotelLoyaltyAdjust(nightly, loyalty = {}) {
  // Elite status does not cut the rate; it removes resort fees and adds
  // breakfast. Modeled as a flat per-night offset.
  const tier = loyalty.hotelStatus;
  if (!tier || tier === 'none') return { nightly, perNightCredit: 0 };
  const credit = tier === 'top' ? 42 : tier === 'mid' ? 26 : 12;
  return { nightly, perNightCredit: credit };
}

/**
 * Whole-trip per-person estimate.
 * rounds = number of rounds played; nights = hotel nights.
 */
export function estimateTripCost({
  courses, destination, nights, rounds, groupSize, monthIndex,
  originAirport, destAirport, airMiles, loyalty = {},
}) {
  const feeList = courses
    .slice(0, rounds)
    .map((c) => estimateGreenFee(c, monthIndex, destination));
  while (feeList.length < rounds && feeList.length > 0) {
    feeList.push(feeList[feeList.length - 1]);
  }
  const golf = feeList.reduce((a, b) => a + b, 0);

  const rawNightly = estimateNightlyRate(destination, monthIndex);
  const { perNightCredit } = hotelLoyaltyAdjust(rawNightly, loyalty);
  // Group trips share rooms; two to a room is the common case.
  const occupancy = groupSize >= 2 ? 2 : 1;
  const lodging = Math.round(((rawNightly - perNightCredit) / occupancy) * nights);

  const airfare = estimateAirfare(originAirport, destAirport, airMiles, loyalty) ?? 0;

  // Ground: one rental van per four golfers, split.
  const vans = Math.ceil(groupSize / 4);
  const ground = Math.round(((95 * nights * vans) / groupSize) + 40);

  // Food and incidentals outside golf.
  const dining = Math.round((68 + (destination.amenitySeed?.dining ?? 1) * 16) * nights);

  const total = golf + lodging + airfare + ground + dining;
  return {
    perPerson: {
      golf, lodging, airfare, ground, dining, total,
    },
    groupTotal: total * groupSize,
    assumptions: {
      occupancy, nights, rounds, vans,
      nightlyRate: rawNightly,
      loyaltyCreditPerNight: perNightCredit,
      source: 'model',
    },
  };
}
