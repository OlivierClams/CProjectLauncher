#!/bin/bash
# Compile CProjectLauncher.app : une seule app, de macOS 12 Monterey à
# macOS 27 Golden Gate. Elle choisit elle-même les API selon le système.
#
#   ./build.sh               app pour l'architecture de ce Mac
#   ./build.sh --universal   app Apple Silicon + Intel (à copier sur un Mac Intel)
set -e
cd "$(dirname "$0")"

APP="CProjectLauncher.app"
MIN_MACOS="12.0"

if ! command -v swiftc >/dev/null 2>&1; then
  echo "❌ swiftc introuvable. Installe les outils en ligne de commande :"
  echo "   xcode-select --install"
  exit 1
fi

HOST_ARCH="$(uname -m)"
if [ "$1" = "--universal" ]; then
  ARCHS="arm64 x86_64"
else
  ARCHS="$HOST_ARCH"
fi

OS_VERSION="$(sw_vers -productVersion 2>/dev/null || echo '?')"
SDK="$(xcrun --sdk macosx --show-sdk-version 2>/dev/null || echo '?')"
echo "→ macOS $OS_VERSION, SDK $SDK, minimum macOS $MIN_MACOS, architectures : $ARCHS"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$BUILD_DIR"' EXIT

SLICES=""
for ARCH in $ARCHS; do
  echo "→ Compilation $ARCH…"
  if ! swiftc -O \
       -target "${ARCH}-apple-macos${MIN_MACOS}" \
       -o "$BUILD_DIR/CProjectLauncher-$ARCH" \
       $(find Sources -name '*.swift'); then
    echo "❌ Échec de compilation pour $ARCH."
    echo "   Si ton SDK ne gère plus cette architecture ou macOS $MIN_MACOS, compile sur le Mac cible avec ./build.sh."
    exit 1
  fi
  SLICES="$SLICES $BUILD_DIR/CProjectLauncher-$ARCH"
done

# Un seul binaire, ou fusion des architectures avec lipo.
if [ "$(echo $ARCHS | wc -w)" -gt 1 ]; then
  lipo -create $SLICES -output "$APP/Contents/MacOS/CProjectLauncher"
else
  cp $SLICES "$APP/Contents/MacOS/CProjectLauncher"
fi

cp Resources/Info.plist "$APP/Contents/Info.plist"
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"

# Attributs étendus (quarantaine, Finder) : codesign refuse de signer s'il en reste.
xattr -cr "$APP"

echo "→ Signature ad hoc…"
codesign --force --deep --sign - "$APP"
codesign --verify --deep "$APP"

echo ""
echo "✅ Build terminé : $APP ($(lipo -archs "$APP/Contents/MacOS/CProjectLauncher"))"
echo "   Compilé sur ce Mac, il s'ouvre par double-clic."
echo "   Si macOS le bloque : macOS 15 et plus → Réglages Système > Confidentialité et sécurité >"
echo "   « Ouvrir quand même » ; macOS 12 à 14 → clic droit > Ouvrir."
