#!/bin/sh
# Build the static site for GitHub Pages: copy public/ into $1 with cache-busting query strings.
set -e
DST="$1"; V="${2:-dev}"
mkdir -p "$DST"
cp -r public/. "$DST"/
touch "$DST/.nojekyll"
sed -i "s#src=\"app.js\"#src=\"app.js?v=$V\"#; s#href=\"styles.css\"#href=\"styles.css?v=$V\"#" "$DST/index.html"
sed -i -E "s#from '(\./lib/[a-z]+\.js)'#from '\1?v=$V'#g" "$DST/app.js"
sed -i -E "s#from '(\./[a-z]+\.js)'#from '\1?v=$V'#g" "$DST"/lib/*.js
echo "$V" > "$DST/build.txt"
