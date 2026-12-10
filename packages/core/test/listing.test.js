import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseListing, listingHost } from '../../server/src/listing.js';

test('listingHost accepts Airbnb and VRBO over https only', () => {
  assert.equal(listingHost('https://www.airbnb.com/rooms/123').site, 'airbnb');
  assert.equal(listingHost('https://www.airbnb.co.uk/rooms/123').site, 'airbnb');
  assert.equal(listingHost('https://www.vrbo.com/1234567').site, 'vrbo');
  assert.equal(listingHost('http://www.airbnb.com/rooms/1'), null);
  assert.equal(listingHost('https://airbnb.com.evil.io/rooms/1'), null);
  assert.equal(listingHost('https://169.254.169.254/'), null);
  assert.equal(listingHost('not a url'), null);
});

test('parseListing reads an Airbnb summary title', () => {
  const html = `<head><title>Desert Oasis w/ Pool &amp; Putting Green - Houses for Rent in Scottsdale - Airbnb</title>
    <meta property="og:title" content="Home in Scottsdale · ★4.92 · 5 bedrooms · 7 beds · 4 baths">
    <meta property="og:description" content="Desert Oasis w/ Pool &amp; Putting Green">
    <meta property="og:image" content="https://a0.muscache.com/im/pictures/abc.jpg"></head>`;
  assert.deepEqual(parseListing(html, 'airbnb'), { title: 'Desert Oasis w/ Pool & Putting Green', photo: 'https://a0.muscache.com/im/pictures/abc.jpg', bedrooms: 5 });
});

test('parseListing reads a VRBO page', () => {
  const html = `<meta property="og:title" content="Golf Course Retreat | 4BR | Sleeps 10 - Vrbo">
    <meta name="description" content="4 bedrooms, 3 bathrooms, sleeps 10.">`;
  const out = parseListing(html, 'vrbo');
  assert.equal(out.title, 'Golf Course Retreat | 4BR | Sleeps 10');
  assert.equal(out.bedrooms, 4);
  assert.equal(out.photo, null);
});

test('parseListing returns nothing from a block page', () => {
  assert.deepEqual(parseListing('<html><head><title></title></head></html>', 'vrbo'), { title: null, photo: null, bedrooms: null });
});
