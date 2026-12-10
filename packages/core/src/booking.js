// Booking hand-off links.
//
// Fourball never takes a booking or a payment. Each function here builds a
// URL that opens the airline's or hotel brand's own search with the trip
// already filled in; the user books and pays on that site.
//
// Deep-link formats are not public APIs and brands change them. Every builder
// is a single small function so one that breaks can be fixed in isolation, and
// each falls back to the brand's search page if a parameter stops working.

const enc = encodeURIComponent;

/** 'YYYY-MM-DD' -> { y, m, d } as strings, m and d zero-padded. */
function parts(iso) {
  const [y, m, d] = iso.split('-');
  return { y, m, d };
}
const mdy = (iso) => { const p = parts(iso); return `${p.m}/${p.d}/${p.y}`; };

/* ---------------- where to search for hotels ----------------
   Destination names are regions ("Pinehurst / Southern Pines"). Hotel sites
   want one town. By default the first segment of the name plus the state is
   used; these overrides cover regions whose first segment is not a town a
   hotel search will resolve, or where the chain hotels sit somewhere else. */
export const HOTEL_PLACE_OVERRIDES = {
  monterey: 'Monterey, CA',
  'sand-valley': 'Wisconsin Rapids, WI',
  brainerd: 'Brainerd, MN',
  streamsong: 'Lakeland, FL',
  'palm-beach': 'West Palm Beach, FL',
  'lake-oconee': 'Greensboro, GA',
  'sea-island': 'St. Simons Island, GA',
  poconos: 'Stroudsburg, PA',
  'long-island': 'Riverhead, NY',
  'new-york': 'New York, NY',
  'hudson-valley': 'Poughkeepsie, NY',
  'finger-lakes': 'Rochester, NY',
  'cape-cod': 'Hyannis, MA',
  berkshires: 'Pittsfield, MA',
  'coastal-maine': 'Portland, ME',
  vermont: 'Burlington, VT',
  'black-hills': 'Rapid City, SD',
  'bay-area': 'San Francisco, CA',
  oahu: 'Honolulu, HI',
  'big-island': 'Waikoloa, HI',
  lanai: 'Lanai City, HI',
  'mullen-ne': 'North Platte, NE',
  'white-sulphur': 'White Sulphur Springs, WV',
};

export function hotelPlace(dest) {
  if (HOTEL_PLACE_OVERRIDES[dest.id]) return HOTEL_PLACE_OVERRIDES[dest.id];
  const town = dest.name.split(' / ')[0].replace(/\s*\(.*\)\s*/, '').trim();
  return `${town}, ${dest.state}`;
}

/* ---------------- hotels ---------------- */
// q = { place, checkIn, checkOut, rooms, adults }  (dates ISO YYYY-MM-DD)
// adults is the whole party; brands that ask per room get it divided.
const perRoom = (q) => Math.max(1, Math.ceil(q.adults / q.rooms));

export const HOTEL_BRANDS = [
  {
    key: 'marriott', name: 'Marriott', program: 'Bonvoy',
    url: (q) => 'https://www.marriott.com/search/findHotels.mi'
      + `?destinationAddress.destination=${enc(q.place)}`
      + `&fromDate=${mdy(q.checkIn)}&toDate=${mdy(q.checkOut)}`
      + `&roomCount=${q.rooms}&numAdultsPerRoom=${perRoom(q)}`,
  },
  {
    key: 'hilton', name: 'Hilton', program: 'Honors',
    url: (q) => 'https://www.hilton.com/en/search/'
      + `?query=${enc(q.place)}&arrivalDate=${q.checkIn}&departureDate=${q.checkOut}`
      + `&flexibleDates=false&numRooms=${q.rooms}`
      + Array.from({ length: q.rooms }, (_, i) => `&room${i + 1}NumAdults=${perRoom(q)}`).join(''),
  },
  {
    key: 'hyatt', name: 'Hyatt', program: 'World of Hyatt',
    url: (q) => `https://www.hyatt.com/search/hotels/en-US/${enc(q.place)}`
      + `?checkinDate=${q.checkIn}&checkoutDate=${q.checkOut}`
      + `&rooms=${q.rooms}&adults=${q.adults}&kids=0`,
  },
  {
    key: 'ihg', name: 'IHG', program: 'IHG One',
    // IHG encodes month-year as MMYYYY with a zero-based month.
    url: (q) => {
      const i = parts(q.checkIn), o = parts(q.checkOut);
      const my = (p) => String(Number(p.m) - 1).padStart(2, '0') + p.y;
      return 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search'
        + `?qDest=${enc(q.place)}&qCiD=${i.d}&qCiMy=${my(i)}&qCoD=${o.d}&qCoMy=${my(o)}`
        + `&qAdlt=${q.adults}&qChld=0&qRms=${q.rooms}`;
    },
  },
  {
    key: 'wyndham', name: 'Wyndham', program: 'Wyndham Rewards',
    url: (q) => 'https://www.wyndhamhotels.com/hotels/search'
      + `?destination=${enc(q.place)}&checkInDate=${mdy(q.checkIn)}&checkOutDate=${mdy(q.checkOut)}`
      + `&rooms=${q.rooms}&adults=${q.adults}&children=0`,
  },
  {
    key: 'choice', name: 'Choice', program: 'Choice Privileges',
    url: (q) => 'https://www.choicehotels.com/search'
      + `?placeName=${enc(q.place)}&checkInDate=${q.checkIn}&checkOutDate=${q.checkOut}`
      + `&ratePlanCode=RACK&adults=${perRoom(q)}&minors=0&rooms=${q.rooms}`,
  },
  {
    key: 'bestwestern', name: 'Best Western', program: 'BW Rewards',
    url: (q) => 'https://www.bestwestern.com/en_US/book/hotel-search.html'
      + `?destination=${enc(q.place)}&checkinDate=${q.checkIn}&checkoutDate=${q.checkOut}`
      + `&rooms=${q.rooms}&adults=${perRoom(q)}`,
  },
];

export function hotelLinks(q, preferred) {
  return orderPreferred(HOTEL_BRANDS, preferred).map((b) => ({
    key: b.key, name: b.name, program: b.program, preferred: b.key === preferred, url: b.url(q),
  }));
}

/* ---------------- flights ---------------- */
// q = { from, to, depart, ret, adults }  (IATA codes, ISO dates)

export const AIRLINES = [
  {
    key: 'AA', name: 'American',
    url: (q) => {
      const slices = [
        { orig: q.from, origNearby: false, dest: q.to, destNearby: false, date: q.depart },
        { orig: q.to, origNearby: false, dest: q.from, destNearby: false, date: q.ret },
      ];
      return 'https://www.aa.com/booking/search?locale=en_US'
        + `&pax=${q.adults}&adult=${q.adults}&child=0&infant=0&type=roundTrip&searchType=Revenue&cabin=&carriers=ALL`
        + `&slices=${enc(JSON.stringify(slices))}`;
    },
  },
  {
    key: 'DL', name: 'Delta',
    url: (q) => 'https://www.delta.com/flight-search/book-a-flight'
      + `?tripType=ROUND_TRIP&originCity=${q.from}&destinationCity=${q.to}`
      + `&departureDate=${mdy(q.depart)}&returnDate=${mdy(q.ret)}&paxCount=${q.adults}`,
  },
  {
    key: 'UA', name: 'United',
    url: (q) => 'https://www.united.com/en/us/fsr/choose-flights'
      + `?f=${q.from}&t=${q.to}&d=${q.depart}&r=${q.ret}&px=${q.adults}&taxng=1&tt=1&sc=7`,
  },
  {
    key: 'WN', name: 'Southwest',
    url: (q) => 'https://www.southwest.com/air/booking/select.html'
      + `?originationAirportCode=${q.from}&destinationAirportCode=${q.to}&returnAirportCode=`
      + `&departureDate=${q.depart}&departureTimeOfDay=ALL_DAY&returnDate=${q.ret}&returnTimeOfDay=ALL_DAY`
      + `&adultPassengersCount=${q.adults}&tripType=roundtrip&fareType=USD`,
  },
  {
    key: 'AS', name: 'Alaska',
    url: (q) => 'https://www.alaskaair.com/search/results'
      + `?A=${q.adults}&C=0&L=0&O=${q.from}&D=${q.to}&OD=${q.depart}&DD=${q.ret}&RT=true`,
  },
];

/** Google Flights compares every carrier on the route, so it leads. */
export function googleFlightsUrl(q) {
  const text = `Flights from ${q.from} to ${q.to} on ${q.depart} through ${q.ret} for ${q.adults} adults`;
  return `https://www.google.com/travel/flights?q=${enc(text)}`;
}

export function flightLinks(q, preferred) {
  return orderPreferred(AIRLINES, preferred).map((a) => ({
    key: a.key, name: a.name, preferred: a.key === preferred, url: a.url(q),
  }));
}

/* ---------------- helpers ---------------- */
function orderPreferred(list, preferred) {
  if (!preferred) return list;
  return [...list.filter((x) => x.key === preferred), ...list.filter((x) => x.key !== preferred)];
}

/** Rooms the cost model assumes: two golfers to a room. */
export function defaultRooms(groupSize) {
  return Math.max(1, Math.ceil(groupSize / 2));
}
