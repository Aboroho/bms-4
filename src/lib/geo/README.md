# Bangladesh location data

`bd-locations.json` holds all 8 divisions, 64 districts and 494 upazilas/thanas
with English and Bengali names, generated from the MIT-licensed
[`bangladesh-geojson`](https://github.com/ifahimreza/bangladesh-geojson) package
(a dev dependency; the generated file is committed so the app needs no runtime
network or extra dependency).

Shape:

```json
{
  "divisions": ["Barishal", "Chattogram", "..."],
  "districts": [
    {
      "en": "Bogura",
      "bn": "বগুড়া",
      "division": "Rajshahi",
      "upazilas": [{ "en": "Bogura Sadar", "bn": "বগুড়া সদর" }]
    }
  ]
}
```

Two deliberate corrections to the source:

1. Upazila names that still carried the pre-2018 district spelling were renamed
   (`Bogra Sadar` → `Bogura Sadar`, `Comilla Sadar` → `Cumilla Sadar`, and the
   same for Jessore, Chittagong, Barisal, Khagrachari, Lakshmipur, Netrokona and
   Jhalokati). A courier sheet has to agree with the district it prints next to.
2. `bd-locations.ts` maps the old and alternative spellings (Bogra, Comilla,
   Chittagong, Jessore, Cox's Bazar variants…) onto the official names, so old
   records still resolve and new ones are always stored one way.

To regenerate after a source update:

```bash
node -e "…"   # see the generation script in the commit that added this file
```
