/**
 * Bangladesh Area/Thana dataset (static, code-side — never in the database).
 *
 * The matching engine and the Area/Thana picker both consume THIS module. It
 * combines two layers:
 *
 *  1. OFFICIAL administrative locations — derived at module load from the
 *     existing `bd-locations.json` (64 districts, 494 upazilas/thanas), so the
 *     official dataset is reused, never duplicated.
 *  2. CURATED delivery locations — metropolitan thanas, well-known
 *     neighbourhoods, zones and numbered sectors that people actually write in
 *     delivery addresses (Uttara, Mirpur 10, Bashundhara R/A, Agrabad, …).
 *     Many of these are NOT official upazilas of their district (Dhaka
 *     district's official list only holds the five peripheral upazilas), and
 *     they must not require an official designation to be selectable.
 *
 * Every entry carries its parent district (a canonical district name from
 * `bd-locations.json`) — an area NEVER exists without a district. Where a
 * locality name genuinely occurs in several districts (New Market, Kotwali,
 * Khanpur, Kaliganj…), the entries are separate per district and the matcher
 * resolves the district from address clues or reports ambiguity — it never
 * guesses. Relationships are curated facts only; none are invented.
 *
 * Internal classification (`type`) distinguishes official thana/upazila from
 * metropolitan area, neighbourhood, zone and sector. The UI shows all of them
 * under the single "Area/Thana" label with a small type chip.
 */
import { DISTRICTS } from './bd-locations';
import { bengaliToEnglishDigits, toBengaliDigits } from '@/lib/validation/phone';

export type BdAreaType = 'thana' | 'upazila' | 'metropolitan_area' | 'neighbourhood' | 'zone' | 'sector';

export type BdArea = {
  /** Stable internal ID (not a database reference). */
  id: string;
  /** Canonical English name — the value stored in the existing upazila string field. */
  en: string;
  /** Bengali name, where known. */
  bn?: string;
  /** Alternative English spellings and spellings users actually type. */
  aliases?: string[];
  /** Parent district — canonical English name from bd-locations.json. */
  district: string;
  type: BdAreaType;
  /** Provenance of the entry. */
  source: string;
  /**
   * Optional verification note for metropolitan police stations: which
   * sources were checked and when. See src/lib/geo/README.md.
   */
  sourceRef?: string;
};

function slug(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * The 494 official upazila/thana rows, derived from the existing reference
 * data. The source JSON contains a handful of duplicated rows (e.g. Natore
 * Sadar twice), so derivation dedupes by district + name — official data is
 * reused, never duplicated or lost.
 */
const seenOfficial = new Set<string>();
export const OFFICIAL_LOCATIONS: BdArea[] = DISTRICTS.flatMap((district) =>
  district.upazilas
    .filter((upazila) => {
      const key = `${district.en}|${upazila.en}`;
      if (seenOfficial.has(key)) return false;
      seenOfficial.add(key);
      return true;
    })
    .map((upazila) => ({
      id: `upazila-${slug(district.en)}-${slug(upazila.en)}`,
      en: upazila.en,
      bn: upazila.bn,
      district: district.en,
      type: 'upazila' as const,
      source: 'official:bangladesh-geojson',
    })),
);

type CuratedArea = Omit<BdArea, 'source'>;

/**
 * Curated metropolitan areas, localities and sectors.
 *
 * Sources: Dhaka's two city corporations' thanas, widely used delivery
 * localities per city, and the numbered sectors/sections residents write.
 * Bengali names are included where they are in common use.
 */
const CURATED: CuratedArea[] = [
  // ---- Dhaka (North/South City) thanas ---------------------------------
  { id: 'dhaka-uttara', en: 'Uttara', bn: 'উত্তরা', aliases: ['Uttara Model', 'Uttara Model Town'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-uttara-sector-1', en: 'Uttara Sector 1', bn: 'উত্তরা সেক্টর ১', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-2', en: 'Uttara Sector 2', bn: 'উত্তরা সেক্টর ২', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-3', en: 'Uttara Sector 3', bn: 'উত্তরা সেক্টর ৩', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-4', en: 'Uttara Sector 4', bn: 'উত্তরা সেক্টর ৪', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-5', en: 'Uttara Sector 5', bn: 'উত্তরা সেক্টর ৫', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-6', en: 'Uttara Sector 6', bn: 'উত্তরা সেক্টর ৬', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-7', en: 'Uttara Sector 7', bn: 'উত্তরা সেক্টর ৭', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-8', en: 'Uttara Sector 8', bn: 'উত্তরা সেক্টর ৮', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-9', en: 'Uttara Sector 9', bn: 'উত্তরা সেক্টর ৯', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-10', en: 'Uttara Sector 10', bn: 'উত্তরা সেক্টর ১০', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-11', en: 'Uttara Sector 11', bn: 'উত্তরা সেক্টর ১১', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-12', en: 'Uttara Sector 12', bn: 'উত্তরা সেক্টর ১২', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-uttara-sector-13', en: 'Uttara Sector 13', bn: 'উত্তরা সেক্টর ১৩', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur', en: 'Mirpur', bn: 'মিরপুর', aliases: ['Mirpur Model'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-mirpur-1', en: 'Mirpur 1', bn: 'মিরপুর ১', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-2', en: 'Mirpur 2', bn: 'মিরপুর ২', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-3', en: 'Mirpur 3', bn: 'মিরপুর ৩', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-4', en: 'Mirpur 4', bn: 'মিরপুর ৪', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-5', en: 'Mirpur 5', bn: 'মিরপুর ৫', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-6', en: 'Mirpur 6', bn: 'মিরপুর ৬', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-7', en: 'Mirpur 7', bn: 'মিরপুর ৭', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-8', en: 'Mirpur 8', bn: 'মিরপুর ৮', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-9', en: 'Mirpur 9', bn: 'মিরপুর ৯', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-10', en: 'Mirpur 10', bn: 'মিরপুর ১০', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-11', en: 'Mirpur 11', bn: 'মিরপুর ১১', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-mirpur-dohs', en: 'Mirpur DOHS', bn: 'মিরপুর ডিওএইচএস', aliases: ['DOHS Mirpur'], district: 'Dhaka', type: 'zone' },
  { id: 'dhaka-pallabi', en: 'Pallabi', bn: 'পল্লবী', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-kazipara', en: 'Kazipara', bn: 'কাজিপাড়া', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-mohammadpur', en: 'Mohammadpur', bn: 'মোহাম্মদপুর', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-adabor', en: 'Adabor', bn: 'আদাবর', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-shyamoli', en: 'Shyamoli', bn: 'শ্যামলী', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-shekertek', en: 'Shekertek', bn: 'শেখেরটেক', aliases: ['Sheikhertek'], district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-dhanmondi', en: 'Dhanmondi', bn: 'ধানমন্ডি', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-kalabagan', en: 'Kalabagan', bn: 'কালাবাগান', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-lalmatia', en: 'Lalmatia', bn: 'লালমাটিয়া', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-azimpur', en: 'Azimpur', bn: 'আজিমপুর', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-gulshan', en: 'Gulshan', bn: 'গুলশান', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-gulshan-1', en: 'Gulshan 1', bn: 'গুলশান ১', aliases: ['Gulshan-1'], district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-gulshan-2', en: 'Gulshan 2', bn: 'গুলশান ২', aliases: ['Gulshan-2'], district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-banani', en: 'Banani', bn: 'বনানী', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-banani-dohs', en: 'Banani DOHS', bn: 'বনানী ডিওএইচএস', aliases: ['DOHS Banani'], district: 'Dhaka', type: 'zone' },
  { id: 'dhaka-mohakhali', en: 'Mohakhali', bn: 'মোহাখালী', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-bashundhara', en: 'Bashundhara Residential Area', bn: 'বসুন্ধরা আবাসিক এলাকা', aliases: ['Bashundhara R/A', 'Bashundhara RA', 'Bashundhara', 'বসুন্ধরা'], district: 'Dhaka', type: 'metropolitan_area' },
  { id: 'dhaka-nikunja', en: 'Nikunja', bn: 'নিকুঞ্জ', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-nikunja-1', en: 'Nikunja 1', bn: 'নিকুঞ্জ ১', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-nikunja-2', en: 'Nikunja 2', bn: 'নিকুঞ্জ ২', district: 'Dhaka', type: 'sector' },
  { id: 'dhaka-baridhara', en: 'Baridhara', bn: 'বারিধারা', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-badda', en: 'Badda', bn: 'বাড্ডা', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-vatara', en: 'Vatara', bn: 'ভাটারা', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-khilkhet', en: 'Khilkhet', bn: 'খিলখেত', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-banasree', en: 'Banasree', bn: 'বনশ্রী', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-aftabnagar', en: 'Aftabnagar', bn: 'আফতাবনগর', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-rampura', en: 'Rampura', bn: 'রামপুরা', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-khilgaon', en: 'Khilgaon', bn: 'খিলগাঁও', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-malibagh', en: 'Malibagh', bn: 'মালিবাগ', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-mouchak', en: 'Mouchak', bn: 'মৌচাক', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-moghbazar', en: 'Moghbazar', bn: 'মগবাজার', aliases: ['Mogh Bazar'], district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-shantinagar', en: 'Shantinagar', bn: 'শান্তিনগর', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-kakrail', en: 'Kakrail', bn: 'কাকরাইল', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-segunbagicha', en: 'Segunbagicha', bn: 'সেগুনবাগিচা', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-ramna', en: 'Ramna', bn: 'রমনা', aliases: ['Ramna Model'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-shahbagh', en: 'Shahbagh', bn: 'শাহবাগ', aliases: ['Shahbag', 'Shaheb Bagh'], district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-tejgaon', en: 'Tejgaon', bn: 'তেজগাঁও', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-farmgate', en: 'Farmgate', bn: 'ফার্মগেট', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-panthapath', en: 'Panthapath', bn: 'পান্থপথ', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-elephant-road', en: 'Elephant Road', bn: 'এলিফ্যান্ট রোড', district: 'Dhaka', type: 'neighbourhood' },
  { id: 'dhaka-new-market', en: 'New Market', bn: 'নিউ মার্কেট', aliases: ['Newmarket'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-motijheel', en: 'Motijheel', bn: 'মতিঝিল', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-paltan', en: 'Paltan', bn: 'পল্টন', aliases: ['Paltan Model'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-kotwali', en: 'Kotwali', bn: 'কোতোয়ালী', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-wari', en: 'Wari', bn: 'ওয়ারী', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-jatrabari', en: 'Jatrabari', bn: 'যাত্রাবাড়ী', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-shonir-akhra', en: 'Shonir Akhra', bn: 'সৈনিক আখড়া', aliases: ['Sonir Akhra'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-lalbagh', en: 'Lalbagh', bn: 'লালবাগ', aliases: ['Lalbag'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-hazaribagh', en: 'Hazaribagh', bn: 'হাজারীবাগ', aliases: ['Hazaribag'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-chawkbazar', en: 'Chawkbazar', bn: 'চকবাজার', aliases: ['Chackbazar', 'Chalkbazar', 'Chowk Bazar'], district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-sutrapur', en: 'Sutrapur', bn: 'সূত্রাপুর', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-bangshal', en: 'Bangshal', bn: 'বংশাল', district: 'Dhaka', type: 'thana' },
  { id: 'dhaka-old-dhaka', en: 'Old Dhaka', bn: 'পুরান ঢাকা', aliases: ['Puran Dhaka', 'Purano Dhaka'], district: 'Dhaka', type: 'metropolitan_area' },
  { id: 'dhaka-kafrul', en: 'Kafrul', bn: 'কাফরুল', district: 'Dhaka', type: 'thana' },

  // ---- Chattogram -------------------------------------------------------
  { id: 'chattogram-kotwali', en: 'Kotwali', bn: 'কোতোয়ালী', district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-pahartali', en: 'Pahartali', bn: 'পাহাড়তলী', district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-panchlaish', en: 'Panchlaish', bn: 'পাঁচলাইশ', district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-chandgaon', en: 'Chandgaon', bn: 'চান্দগাঁও', district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-akbarshah', en: 'Akbarshah', bn: 'আকবরশাহ', aliases: ['Akborsha', 'Akbar Shah'], district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-bakalia', en: 'Bakalia', bn: 'বাকলিয়া', aliases: ['Bakolia'], district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-double-mooring', en: 'Double Mooring', bn: 'ডাবল মুরিং', aliases: ['Doublemooring'], district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-sadarghat', en: 'Sadarghat', bn: 'সদরঘাট', aliases: ['Shodhorgat'], district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-halishahar', en: 'Halishahar', bn: 'হালিশহর', aliases: ['Hali Shohor'], district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-khulshi', en: 'Khulshi', bn: 'খুলশী', aliases: ['Kulshi'], district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-bayezid-bostami', en: 'Bayezid Bostami', bn: 'বায়েজিদ বোস্তামী', aliases: ['Bayezid', 'Baijid Bostami', 'Bayazid Bostami'], district: 'Chattogram', type: 'thana' },
  { id: 'chattogram-agrabad', en: 'Agrabad', bn: 'আগ্রাবাদ', aliases: ['Agrabaad'], district: 'Chattogram', type: 'metropolitan_area' },
  { id: 'chattogram-nasirabad', en: 'Nasirabad', bn: 'নাসিরাবাদ', district: 'Chattogram', type: 'neighbourhood' },
  { id: 'chattogram-muradpur', en: 'Muradpur', bn: 'মুরাদপুর', district: 'Chattogram', type: 'neighbourhood' },
  { id: 'chattogram-bahaddarhat', en: 'Bahaddarhat', bn: 'বাহাদ্দারহাট', district: 'Chattogram', type: 'neighbourhood' },
  { id: 'chattogram-gec-circle', en: 'GEC Circle', bn: 'জিইসি সার্কেল', aliases: ['GEC'], district: 'Chattogram', type: 'neighbourhood' },
  { id: 'chattogram-patenga', en: 'Patenga', bn: 'পতেঙ্গা', aliases: ['Potenga'], district: 'Chattogram', type: 'thana' },

  // ---- Gazipur ----------------------------------------------------------
  { id: 'gazipur-board-bazar', en: 'Board Bazar', bn: 'বোর্ড বাজার', aliases: ['Boardbazar'], district: 'Gazipur', type: 'neighbourhood' },
  { id: 'gazipur-chowrasta', en: 'Chowrasta', bn: 'চৌরাস্তা', aliases: ['Chourasta'], district: 'Gazipur', type: 'neighbourhood' },

  // ---- Narayanganj / Jashore (a genuinely shared locality name) ---------
  { id: 'narayanganj-chashara', en: 'Chashara', bn: 'চাষাঢ়া', district: 'Narayanganj', type: 'neighbourhood' },
  { id: 'narayanganj-khanpur', en: 'Khanpur', bn: 'খানপুর', district: 'Narayanganj', type: 'neighbourhood' },
  { id: 'jashore-khanpur', en: 'Khanpur', bn: 'খানপুর', district: 'Jashore', type: 'neighbourhood' },

  // ---- Sylhet -----------------------------------------------------------
  { id: 'sylhet-shahi-eidgah', en: 'Shahi Eidgah', bn: 'শাহী ঈদগাহ', district: 'Sylhet', type: 'neighbourhood' },
  { id: 'sylhet-ambarkhana', en: 'Ambarkhana', bn: 'আম্বরখানা', aliases: ['Amberkhana'], district: 'Sylhet', type: 'neighbourhood' },
  { id: 'sylhet-zindabazar', en: 'Zindabazar', bn: 'জিন্দাবাজার', aliases: ['Jindabazar'], district: 'Sylhet', type: 'neighbourhood' },
  { id: 'sylhet-shibgonj', en: 'Shibgonj', bn: 'শিবগঞ্জ', aliases: ['Shibganj'], district: 'Sylhet', type: 'neighbourhood' },
  { id: 'sylhet-subid-bazar', en: 'Subid Bazar', bn: 'সুবিদ বাজার', district: 'Sylhet', type: 'neighbourhood' },
  { id: 'sylhet-pathantula', en: 'Pathantula', bn: 'পাথন্তুলা', district: 'Sylhet', type: 'neighbourhood' },
  { id: 'sylhet-new-market', en: 'New Market', bn: 'নিউ মার্কেট', district: 'Sylhet', type: 'neighbourhood' },

  // ---- Khulna -----------------------------------------------------------
  { id: 'khulna-sonadanga', en: 'Sonadanga', bn: 'সোনাডাঙ্গা', aliases: ['Sonadangha'], district: 'Khulna', type: 'thana' },
  { id: 'khulna-khalishpur', en: 'Khalishpur', bn: 'খালিশপুর', district: 'Khulna', type: 'thana' },
  { id: 'khulna-daulatpur', en: 'Daulatpur', bn: 'দৌলতপুর', district: 'Khulna', type: 'thana' },
  { id: 'khulna-khan-jahan-ali', en: 'Khan Jahan Ali', bn: 'খান জাহান আলী', aliases: ['Khanjahan Ali'], district: 'Khulna', type: 'thana' },
  { id: 'khulna-kotwali', en: 'Kotwali', bn: 'কোতোয়ালী', aliases: ['Khulna Kotwali'], district: 'Khulna', type: 'thana' },
  { id: 'khulna-boyra', en: 'Boyra', bn: 'বয়রা', district: 'Khulna', type: 'neighbourhood' },
  { id: 'khulna-nirala', en: 'Nirala', bn: 'নিরালা', district: 'Khulna', type: 'neighbourhood' },
  { id: 'khulna-shibbari', en: 'Shibbari', bn: 'শিববাড়ী', district: 'Khulna', type: 'neighbourhood' },
  { id: 'khulna-new-market', en: 'New Market', bn: 'নিউ মার্কেট', district: 'Khulna', type: 'neighbourhood' },

  // ---- Rajshahi ---------------------------------------------------------
  { id: 'rajshahi-boalia', en: 'Boalia', bn: 'বোআলিয়া', aliases: ['Boalia Model'], district: 'Rajshahi', type: 'thana' },
  { id: 'rajshahi-motihar', en: 'Motihar', bn: 'মতিহার', district: 'Rajshahi', type: 'thana' },
  { id: 'rajshahi-rajpara', en: 'Rajpara', bn: 'রাজপাড়া', district: 'Rajshahi', type: 'thana' },
  { id: 'rajshahi-shah-makhdum', en: 'Shah Makhdum', bn: 'শাহ মখদুম', aliases: ['Shahmokhdum', 'Shah Mokhdum'], district: 'Rajshahi', type: 'thana' },
  { id: 'rajshahi-shaheb-bazar', en: 'Shaheb Bazar', bn: 'সাহেব বাজার', aliases: ['Saheb Bazar'], district: 'Rajshahi', type: 'neighbourhood' },
  { id: 'rajshahi-uposhohor', en: 'Uposhohor', bn: 'উপশহর', aliases: ['Upashahor'], district: 'Rajshahi', type: 'neighbourhood' },
  { id: 'rajshahi-sapura', en: 'Sapura', bn: 'সাপুরা', district: 'Rajshahi', type: 'neighbourhood' },
  { id: 'rajshahi-kazla', en: 'Kazla', bn: 'কাজলা', district: 'Rajshahi', type: 'neighbourhood' },
  { id: 'rajshahi-talaimari', en: 'Talaimari', bn: 'তালাইমারী', district: 'Rajshahi', type: 'neighbourhood' },
  { id: 'rajshahi-binodpur', en: 'Binodpur', bn: 'বিনোদপুর', district: 'Rajshahi', type: 'neighbourhood' },
  { id: 'rajshahi-laxmipur', en: 'Laxmipur', bn: 'লক্ষ্মীপুর', district: 'Rajshahi', type: 'neighbourhood' },

  // ---- Barishal ---------------------------------------------------------
  { id: 'barishal-kotwali', en: 'Kotwali', bn: 'কোতোয়ালী', aliases: ['Kotwali Model', 'Kotowali Model', 'Kotowali'], district: 'Barishal', type: 'thana' },
  { id: 'barishal-rupatoli', en: 'Rupatoli', bn: 'রূপাতলী', aliases: ['Rupatola'], district: 'Barishal', type: 'neighbourhood' },
  { id: 'barishal-nathullabad', en: 'Nathullabad', bn: 'নাথুল্লাবাদ', district: 'Barishal', type: 'neighbourhood' },

  // ---- Rangpur ----------------------------------------------------------
  { id: 'rangpur-tajhat', en: 'Tajhat', bn: 'তাজহাট', district: 'Rangpur', type: 'thana' },
  { id: 'rangpur-dhap', en: 'Dhap', bn: 'ধাপ', district: 'Rangpur', type: 'neighbourhood' },
  { id: 'rangpur-mahiganj', en: 'Mahiganj', bn: 'মহিগঞ্জ', aliases: ['Mahigonj'], district: 'Rangpur', type: 'thana' },

  // ---- Mymensingh -------------------------------------------------------
  { id: 'mymensingh-charpara', en: 'Charpara', bn: 'চরপাড়া', aliases: ['Chorpara'], district: 'Mymensingh', type: 'neighbourhood' },
  { id: 'mymensingh-kewatkhali', en: 'Kewatkhali', bn: 'কেওয়াটখালী', district: 'Mymensingh', type: 'neighbourhood' },

  // ---- Cumilla ----------------------------------------------------------
  { id: 'cumilla-kandirpar', en: 'Kandirpar', bn: 'কান্দিরপাড়', district: 'Cumilla', type: 'neighbourhood' },
  { id: 'cumilla-tomchambridge', en: 'Tomchambridge', bn: 'টমচ্যামব্রিজ', aliases: ['Toms Bridge'], district: 'Cumilla', type: 'neighbourhood' },

  /*
   * ---- Metropolitan police stations ------------------------------------
   *
   * The currently recognized police stations of all eight metropolitan police
   * organizations (DMP, CMP, BMP, KMP, RMP, SMP, RPMP, GMP), verified against
   * the sources in each `sourceRef` (2027-01). These are genuine city thanas,
   * classified as `thana` — not neighbourhoods. Names that collide with an
   * official upazila of the SAME district are deliberately not repeated here
   * (Sylhet's South Surma = upazila "Dakshin Surma"; Rajshahi's Paba upazila)
   * so the picker never shows duplicate options. Mymensingh has no established
   * metropolitan police yet (Mymensingh District Police still covers it).
   */
  // Dhaka Metropolitan Police — 49 stations per police.gov.bd; the list below
  // adds the previously missing ones. Hatirjheel and Uttara East appear in the
  // 50-station DMP rosters (Wikipedia 2025-09, mediabangladesh 2026-07) that
  // postdate the police.gov.bd text and are included for completeness.
  { id: 'dhaka-airport', en: 'Airport', bn: 'বিমানবন্দর', aliases: ['Bimanbandar'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07); Wikipedia (2025-09)' },
  { id: 'dhaka-bhashantek', en: 'Bhashantek', bn: 'ভাষানটেক', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-cantonment', en: 'Cantonment', bn: 'ক্যান্টনমেন্ট', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-darussalam', en: 'Darussalam', bn: 'দারুস সালাম', aliases: ['Darus Salam', 'Darus-Salam'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-daskhinkhan', en: 'Daskhinkhan', bn: 'দক্ষিণখান', aliases: ['Dakshinkhan', 'Dakshin Khan'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-demra', en: 'Demra', bn: 'ডেমরা', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07); Wikipedia (2025-09)' },
  { id: 'dhaka-gandaria', en: 'Gandaria', bn: 'গেন্ডারিয়া', aliases: ['Gendaria'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-hatirjheel', en: 'Hatirjheel', bn: 'হাতিরঝিল', district: 'Dhaka', type: 'thana', sourceRef: 'DMP 50-station roster: Wikipedia (2025-09)' },
  { id: 'dhaka-kadamtoli', en: 'Kadamtoli', bn: 'কাদামটলি', aliases: ['Kadamtala'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-kamrangirchar', en: 'Kamrangirchar', bn: 'কামরাঙ্গিরচর', aliases: ['Kamrangir Char'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-mugda', en: 'Mugda', bn: 'মুগদা', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-rupnagar', en: 'Rupnagar', bn: 'রূপনগর', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-sabujbag', en: 'Sabujbag', bn: 'সবুজবাগ', aliases: ['Sabujbagh'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-shah-ali', en: 'Shah Ali', bn: 'শাহ আলী', aliases: ['Shahali'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-shahjahanpur', en: 'Shahjahanpur', bn: 'শাহজাহানপুর', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-sherebanglanagar', en: 'Sherebanglanagar', bn: 'শেরেবাংলা নগর', aliases: ['Sher-e-Bangla Nagar', 'Sher E Bangla Nagar', 'Sherebangla Nagar'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-shyampur', en: 'Shyampur', bn: 'শ্যামপুর', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-tejgaon-ia', en: 'Tejgaon I/A', bn: 'তেজগাঁও শিল্প এলাকা', aliases: ['Tejgaon Industrial Area', 'Tejgaon IA', 'Tejgaon Shilpanchal'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-turag', en: 'Turag', bn: 'তুরাগ', district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  { id: 'dhaka-uttara-east', en: 'Uttara East', bn: 'উত্তরা পূর্ব', aliases: ['Uttara Purba'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP 50-station roster: Wikipedia (2025-09); mediabangladesh.net (2026-07)' },
  { id: 'dhaka-uttara-west', en: 'Uttara West', bn: 'উত্তরা পশ্চিম', aliases: ['Uttara Paschim'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07); Wikipedia (2025-09)' },
  { id: 'dhaka-uttarkhan', en: 'Uttarkhan', bn: 'উত্তরখান', aliases: ['Uttar Khan'], district: 'Dhaka', type: 'thana', sourceRef: 'DMP: police.gov.bd 49-station list; mediabangladesh.net (2026-07)' },
  // Chattogram Metropolitan Police — 16 stations (Wikipedia 2026-11, police.gov.bd).
  { id: 'chattogram-bandar', en: 'Bandar', bn: 'বন্দর', district: 'Chattogram', type: 'thana', sourceRef: 'CMP 16-station list: Wikipedia (2026-11); police.gov.bd' },
  { id: 'chattogram-chawkbazar', en: 'Chawkbazar', bn: 'চকবাজার', aliases: ['Chackbazar', 'Chalkbazar', 'Chokbazar'], district: 'Chattogram', type: 'thana', sourceRef: 'CMP 16-station list: Wikipedia (2026-11); police.gov.bd' },
  { id: 'chattogram-epz', en: 'EPZ', bn: 'ইপিজেড', aliases: ['CEPZ', 'Chattogram EPZ'], district: 'Chattogram', type: 'thana', sourceRef: 'CMP 16-station list: Wikipedia (2026-11); police.gov.bd' },
  { id: 'chattogram-karnaphuli', en: 'Karnaphuli', bn: 'কর্ণফুলী', aliases: ['Karnafuli', 'Karnaphuly', 'Kornafuli'], district: 'Chattogram', type: 'thana', sourceRef: 'CMP 16-station list: Wikipedia (2026-11); police.gov.bd' },
  // Khulna Metropolitan Police — 8 stations (police.gov.bd; Wikipedia's Khulna
  // article lists Kotwali in the same eight, so both names are kept).
  { id: 'khulna-sadar', en: 'Khulna Sadar', bn: 'খুলনা সদর', district: 'Khulna', type: 'thana', sourceRef: 'KMP 8-station list: police.gov.bd; mediabangladesh.net (2026-07)' },
  { id: 'khulna-labanchara', en: 'Labanchara', bn: 'লবণচরা', aliases: ['Labanchora'], district: 'Khulna', type: 'thana', sourceRef: 'KMP 8-station list: police.gov.bd' },
  { id: 'khulna-harintana', en: 'Harintana', bn: 'হরিনতানা', aliases: ['Horintana'], district: 'Khulna', type: 'thana', sourceRef: 'KMP 8-station list: police.gov.bd' },
  { id: 'khulna-aranghata', en: 'Aranghata', bn: 'আরাংঘাটা', aliases: ['Aranghata'], district: 'Khulna', type: 'thana', sourceRef: 'KMP 8-station list: police.gov.bd' },
  // Rajshahi Metropolitan Police — 12 stations since the 2018 expansion
  // (observerbd 2018-02; dailycountrytodaybd 2025-07; mediabangladesh 2026-07).
  // Paba is represented by the official upazila of the same name.
  { id: 'rajshahi-chandrima', en: 'Chandrima', bn: 'চন্দ্রিমা', district: 'Rajshahi', type: 'thana', sourceRef: 'RMP 12-station list: observerbd.com (2018-02); dailycountrytodaybd.com (2025-07); mediabangladesh.net (2026-07)' },
  { id: 'rajshahi-katakhali', en: 'Katakhali', bn: 'কাটাখালি', aliases: ['Kantakhali'], district: 'Rajshahi', type: 'thana', sourceRef: 'RMP 12-station list: observerbd.com (2018-02); mediabangladesh.net (2026-07)' },
  { id: 'rajshahi-belpukur', en: 'Belpukur', bn: 'বেলপুকুর', district: 'Rajshahi', type: 'thana', sourceRef: 'RMP 12-station list: observerbd.com (2018-02); mediabangladesh.net (2026-07)' },
  { id: 'rajshahi-airport', en: 'Airport', bn: 'বিমানবন্দর', district: 'Rajshahi', type: 'thana', sourceRef: 'RMP 12-station list: observerbd.com (2018-02); mediabangladesh.net (2026-07)' },
  { id: 'rajshahi-kashiadanga', en: 'Kashiadanga', bn: 'কাশিয়াডাঙ্গা', aliases: ['Kasiadanga'], district: 'Rajshahi', type: 'thana', sourceRef: 'RMP 12-station list: observerbd.com (2018-02); mediabangladesh.net (2026-07)' },
  { id: 'rajshahi-damkura', en: 'Damkura', bn: 'দামকুরা', district: 'Rajshahi', type: 'thana', sourceRef: 'RMP 12-station list: observerbd.com (2018-02); mediabangladesh.net (2026-07)' },
  { id: 'rajshahi-karnahar', en: 'Karnahar', bn: 'কর্ণহার', district: 'Rajshahi', type: 'thana', sourceRef: 'RMP 12-station list: observerbd.com (2018-02); mediabangladesh.net (2026-07)' },
  // Sylhet Metropolitan Police — 6 stations (smp.police.gov.bd About page).
  // South Surma is represented by the official upazila "Dakshin Surma".
  { id: 'sylhet-kotwali-model', en: 'Kotwali Model', bn: 'কোতোয়ালী মডেল', aliases: ['Kotwali', 'Sylhet Kotwali'], district: 'Sylhet', type: 'thana', sourceRef: 'SMP 6-station list: smp.police.gov.bd About page' },
  { id: 'sylhet-jalalabad', en: 'Jalalabad', bn: 'জালালাবাদ', district: 'Sylhet', type: 'thana', sourceRef: 'SMP 6-station list: smp.police.gov.bd About page' },
  { id: 'sylhet-airport', en: 'Airport', bn: 'বিমানবন্দর', district: 'Sylhet', type: 'thana', sourceRef: 'SMP 6-station list: smp.police.gov.bd About page' },
  { id: 'sylhet-moglabazar', en: 'Moglabazar', bn: 'মোগলাবাজার', aliases: ['Moglabandar'], district: 'Sylhet', type: 'thana', sourceRef: 'SMP 6-station list: smp.police.gov.bd About page' },
  { id: 'sylhet-shahporan', en: 'Shahporan', bn: 'শাহপরাণ', aliases: ['Hazrat Shah Paran', 'Shah Paran', 'Shahporan (R)'], district: 'Sylhet', type: 'thana', sourceRef: 'SMP 6-station list: smp.police.gov.bd About page' },
  // Barishal Metropolitan Police — 4 stations (police.gov.bd; Wikipedia 2026-04;
  // Rupatali/Char Monai/Kashipur remain PROPOSED, so they stay non-thana).
  { id: 'barishal-airport', en: 'Airport', bn: 'বিমানবন্দর', district: 'Barishal', type: 'thana', sourceRef: 'BMP 4-station list: police.gov.bd; Wikipedia (2026-04)' },
  { id: 'barishal-kawnia', en: 'Kawnia', bn: 'কাউনিয়া', aliases: ['Kawania'], district: 'Barishal', type: 'thana', sourceRef: 'BMP 4-station list: police.gov.bd; Wikipedia (2026-04)' },
  { id: 'barishal-bandar', en: 'Bandar', bn: 'বন্দর', aliases: ['Bondor'], district: 'Barishal', type: 'thana', sourceRef: 'BMP 4-station list: police.gov.bd; Wikipedia (2026-04)' },
  // Rangpur Metropolitan Police — 6 stations (rpmp.gov.bd unit pages;
  // Wikipedia; Dhaka Tribune 2018-09).
  { id: 'rangpur-kotwali', en: 'Kotwali', bn: 'কোতোয়ালী', district: 'Rangpur', type: 'thana', sourceRef: 'RPMP 6-station list: rpmp.gov.bd; Dhaka Tribune (2018-09)' },
  { id: 'rangpur-parshuram', en: 'Parshuram', bn: 'পরশুরাম', aliases: ['Porshuram', 'Proshuram'], district: 'Rangpur', type: 'thana', sourceRef: 'RPMP 6-station list: rpmp.gov.bd; Dhaka Tribune (2018-09)' },
  { id: 'rangpur-haragach', en: 'Haragach', bn: 'হরাগাছ', aliases: ['Haragachha'], district: 'Rangpur', type: 'thana', sourceRef: 'RPMP 6-station list: rpmp.gov.bd; Dhaka Tribune (2018-09)' },
  { id: 'rangpur-hazirhat', en: 'Hazirhat', bn: 'হাজিরহাট', aliases: ['Hazirhat'], district: 'Rangpur', type: 'thana', sourceRef: 'RPMP 6-station list: rpmp.gov.bd; Dhaka Tribune (2018-09)' },
  // Gazipur Metropolitan Police — 8 stations (gmp.gov.bd contact page OC list;
  // Wikipedia Gazipur City Corporation). The city station is "Sadar Thana" on
  // GMP's own pages — distinct from the "Gazipur Sadar" upazila.
  { id: 'gazipur-sadar', en: 'Sadar', bn: 'সদর', aliases: ['Joydebpur', 'Gazipur Sadar Thana', 'Sadar Thana'], district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
  { id: 'gazipur-basan', en: 'Basan', bn: 'বাসন', aliases: ['Bason'], district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
  { id: 'gazipur-konabari', en: 'Konabari', bn: 'কোনাবাড়ী', aliases: ['Konabari'], district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
  { id: 'gazipur-kashimpur', en: 'Kashimpur', bn: 'কাশিমপুর', district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
  { id: 'gazipur-gachha', en: 'Gachha', bn: 'গাছা', aliases: ['Gacha'], district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
  { id: 'gazipur-pubail', en: 'Pubail', bn: 'পূবাইল', aliases: ['Pubail'], district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
  { id: 'gazipur-tongi-east', en: 'Tongi East', bn: 'টঙ্গী পূর্ব', district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
  { id: 'gazipur-tongi-west', en: 'Tongi West', bn: 'টঙ্গী পশ্চিম', district: 'Gazipur', type: 'thana', sourceRef: 'GMP 8-station list: gmp.gov.bd contact page; Wikipedia (2026-10)' },
];

/** All curated areas, with provenance attached. */
export const CURATED_AREAS: BdArea[] = CURATED.map((area) => ({ ...area, source: 'curated:bd-areas' }));

/** Every location the matcher and the picker know about (official + curated). */
export const ALL_LOCATIONS: BdArea[] = [...OFFICIAL_LOCATIONS, ...CURATED_AREAS];

// ---- Per-district helpers -------------------------------------------------

const curatedByDistrict = new Map<string, BdArea[]>();
for (const area of CURATED_AREAS) {
  (curatedByDistrict.get(area.district) ?? curatedByDistrict.set(area.district, []).get(area.district)!).push(area);
}

/** The curated areas of one district (official upazilas come from bd-locations). */
export function curatedAreasOf(district: string | null | undefined): BdArea[] {
  if (!district) return [];
  return curatedByDistrict.get(district) ?? [];
}

/** The small type chip shown beside an Area/Thana option. */
export function areaTypeLabel(type: BdAreaType): string {
  switch (type) {
    case 'thana':
      return 'Thana';
    case 'upazila':
      return 'Upazila';
    case 'metropolitan_area':
    case 'neighbourhood':
    case 'zone':
      return 'Area';
    case 'sector':
      return 'Sector';
  }
}

/** A selectable Area/Thana option: official upazilas first, then curated areas. */
export type AreaOption = { en: string; bn?: string; type: BdAreaType; typeLabel: string; official: boolean };

export function areaOptionsForDistrict(district: string | null | undefined): AreaOption[] {
  const seenOfficial = new Set<string>();
  const official = (district ? DISTRICTS.find((entry) => entry.en === district)?.upazilas ?? [] : [])
    .filter((upazila) => {
      const key = upazila.en.toLowerCase();
      if (seenOfficial.has(key)) return false;
      seenOfficial.add(key);
      return true;
    })
    .map((upazila) => ({
      en: upazila.en,
      bn: upazila.bn,
      type: 'upazila' as const,
      typeLabel: 'Upazila',
      official: true,
    }));
  const officialNames = new Set(official.map((entry) => entry.en.toLowerCase()));
  const curated = curatedAreasOf(district)
    .slice()
    .sort((left, right) => left.en.localeCompare(right.en))
    // A curated thana whose name equals an official upazila of the same
    // district would render as a duplicate selectable option — drop it here
    // (defense in depth; the dataset already avoids such entries).
    .filter((area) => !officialNames.has(area.en.toLowerCase()))
    .map((area) => ({ en: area.en, bn: area.bn, type: area.type, typeLabel: areaTypeLabel(area.type), official: false }));
  return [...official, ...curated];
}

/**
 * Whether a stored Area/Thana value belongs to the district — official
 * upazila OR curated area. This is what the order/customer schemas use so a
 * curated area saved through the existing upazila string field survives
 * normalization (the storage contract is unchanged: same field, same type).
 * Any KNOWN spelling of an area counts (canonical English name, alias or
 * Bengali name), so a free-typed "Bashundhara R/A" is not stripped; values
 * outside the known layers still are.
 */
export function locationBelongsTo(district: string | null | undefined, name: string | null | undefined): boolean {
  if (!district || !name) return false;
  const key = name.trim().toLowerCase();
  if (!key) return false;
  const districtEntry = DISTRICTS.find((entry) => entry.en === district);
  if (districtEntry && districtEntry.upazilas.some((upazila) => upazila.en.toLowerCase() === key)) return true;
  return curatedAreasOf(district).some(
    (area) =>
      area.en.toLowerCase() === key ||
      (area.bn ?? '').toLowerCase() === key ||
      (area.aliases ?? []).some((alias) => alias.toLowerCase() === key),
  );
}

/**
 * English digits → Bengali numerals helper re-exported for the UI reference;
 * the fold used by the matcher converts Bengali digits before matching, so
 * "মিরপুর ১০" and "Mirpur 10" resolve identically.
 */
export { bengaliToEnglishDigits, toBengaliDigits };
