#!/bin/sh
# Builds qws-monitor.apk.   BUILD_TOOLS=<sdk>/build-tools/36 PLATFORM=<sdk>/platforms/android-36 \
#                           KEYSTORE=<file> KEYSTORE_PASS=<password> android/build.sh
# An update is only accepted by a phone when it is signed with the same key: keep the keystore.
set -e
cd "$(dirname "$0")"
VERSION=$(sed -n 's/^  "version": "\(.*\)",/\1/p' ../package.json)
CODE=$(echo "$VERSION" | awk -F. '{ print $1 * 1000000 + $2 * 1000 + $3 }')
JAR="$PLATFORM/android.jar"
rm -rf build && mkdir -p build/classes build/dex
"$BUILD_TOOLS/aapt2" compile --dir res -o build/res.zip
"$BUILD_TOOLS/aapt2" link -o build/app.apk -I "$JAR" --manifest AndroidManifest.xml --version-name "$VERSION" --version-code "$CODE" -A assets build/res.zip
javac --release 8 -Xlint:-options -cp "$JAR" -d build/classes java/app/qws/monitor/*.java
"$BUILD_TOOLS/d8" --release --min-api 26 --lib "$JAR" --output build/dex build/classes/app/qws/monitor/*.class
(cd build/dex && zip -q ../app.apk classes.dex)
"$BUILD_TOOLS/zipalign" -f 4 build/app.apk build/aligned.apk
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --out qws-monitor.apk build/aligned.apk
rm -f qws-monitor.apk.idsig
"$BUILD_TOOLS/apksigner" verify --print-certs qws-monitor.apk | head -2
