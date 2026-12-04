#!/bin/sh
# データ生成の全手順（ゲーム本体とは独立して実行する）
set -e
NODE_USE_ENV_PROXY=1 node scripts/fetch-sources.mjs
mkdir -p work
npx mapshaper raw/ne/admin1.geojson -simplify 6% keep-shapes planar -filter-fields adm1_code,adm0_a3,name,name_ja,name_en,region,type_en,area_sqkm,latitude,longitude -o work/admin1_s.geojson
npx mapshaper raw/ne/admin0.geojson -simplify 6% keep-shapes planar -filter-fields ADM0_A3,ISO_A3,ISO_A3_EH,ISO_A2_EH,NAME,NAME_JA,NAME_LONG,SOVEREIGNT,SOV_A3,TYPE,POP_EST,POP_YEAR,GDP_MD,GDP_YEAR,ECONOMY,INCOME_GRP,CONTINENT,REGION_UN,SUBREGION,LABEL_X,LABEL_Y,UN_A3,FORMAL_EN,NOTE_ADM0 -o work/admin0_s.geojson
python3 scripts/build_regions.py 2> work/log.txt
npx mapshaper work/regions.geojson snap -clean -o format=topojson quantization=1e5 public/data/regions_hi.topo.json
npx mapshaper public/data/regions_hi.topo.json -simplify 35% keep-shapes -o format=topojson quantization=1e5 public/data/regions.topo.json
node scripts/build-data.mjs
