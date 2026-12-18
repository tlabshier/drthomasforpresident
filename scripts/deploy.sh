#!/bin/bash
# Deploy president site dist/ to drthomasforpresident.com via FTP
# Only ADDS files — never deletes anything on the server
#
# Requires env vars: FTP_HOST, FTP_USER, FTP_PASS
# Usage: bash scripts/deploy.sh

set -e

DIST_DIR="$(cd "$(dirname "$0")/../dist" && pwd)"
REMOTE_ROOT="/htdocs"

# Check required env vars
if [ -z "$FTP_HOST" ] || [ -z "$FTP_USER" ] || [ -z "$FTP_PASS" ]; then
  echo "ERROR: Set FTP_HOST, FTP_USER, FTP_PASS environment variables"
  exit 1
fi

echo "=== President Site Deploy ==="
echo "Source: $DIST_DIR"
echo "Target: $FTP_HOST:$REMOTE_ROOT"
echo ""

if [ ! -d "$DIST_DIR" ]; then
  echo "ERROR: dist/ not found. Run 'node scripts/build.mjs' first."
  exit 1
fi

upload_file() {
  local local_path="$1"
  local remote_path="$2"
  curl -s -T "$local_path" "ftp://$FTP_HOST$remote_path" --user "$FTP_USER:$FTP_PASS" --ftp-create-dirs
}

# Upload assets
echo "Uploading assets..."
for f in "$DIST_DIR"/assets/*; do
  [ -f "$f" ] || continue
  fname=$(basename "$f")
  echo "  assets/$fname"
  upload_file "$f" "$REMOTE_ROOT/assets/$fname"
done

# Upload pages
echo ""
echo "Uploading pages..."
for f in "$DIST_DIR"/pages/*; do
  [ -f "$f" ] || continue
  fname=$(basename "$f")
  echo "  pages/$fname"
  upload_file "$f" "$REMOTE_ROOT/pages/$fname"
done

# Upload articles
echo ""
echo "Uploading articles..."
ARTICLE_COUNT=$(ls "$DIST_DIR"/articles/*.html 2>/dev/null | wc -l | tr -d ' ')
echo "  $ARTICLE_COUNT article pages to upload"
UPLOADED=0
for f in "$DIST_DIR"/articles/*.html; do
  [ -f "$f" ] || continue
  fname=$(basename "$f")
  upload_file "$f" "$REMOTE_ROOT/articles/$fname"
  UPLOADED=$((UPLOADED + 1))
  if [ $((UPLOADED % 50)) -eq 0 ]; then
    echo "  $UPLOADED / $ARTICLE_COUNT uploaded..."
  fi
done
echo "  $UPLOADED articles uploaded"

# Upload front page
echo ""
echo "Uploading index.html..."
upload_file "$DIST_DIR/index.html" "$REMOTE_ROOT/index.html"
upload_file "$DIST_DIR/build-manifest.json" "$REMOTE_ROOT/build-manifest.json"

# Patch .htaccess if needed
echo ""
echo "Checking .htaccess..."
HTACCESS_TMP="/tmp/president-htaccess-$$"
curl -s "ftp://$FTP_HOST$REMOTE_ROOT/.htaccess" --user "$FTP_USER:$FTP_PASS" > "$HTACCESS_TMP"

if grep -q "BEGIN PresidentSiteHTML" "$HTACCESS_TMP"; then
  echo "  .htaccess already patched"
else
  PATCHED_TMP="/tmp/president-htaccess-patched-$$"
  cat > "$PATCHED_TMP" << 'HTACCESS_RULE'
# BEGIN PresidentSiteHTML
# Serve static HTML front page instead of WordPress for homepage only
# WordPress handles all other routes normally
<IfModule mod_rewrite.c>
RewriteEngine On
RewriteCond %{REQUEST_URI} ^/$
RewriteCond %{QUERY_STRING} ^$
RewriteCond %{HTTP_COOKIE} !wordpress_logged_in
RewriteRule ^$ /index.html [L]
</IfModule>

# Custom 404 — redirect broken/unbuilt links to coming-soon page
ErrorDocument 404 /pages/coming-soon.html
# END PresidentSiteHTML

HTACCESS_RULE
  cat "$HTACCESS_TMP" >> "$PATCHED_TMP"
  upload_file "$PATCHED_TMP" "$REMOTE_ROOT/.htaccess"
  echo "  .htaccess patched"
  rm "$PATCHED_TMP"
fi
rm -f "$HTACCESS_TMP"

echo ""
echo "=== Deploy complete ==="
echo "  Front page: https://drthomasforpresident.com/"
echo "  Articles:   https://drthomasforpresident.com/pages/articles.html"
echo "  WP admin:   https://drthomasforpresident.com/wp-admin/"
