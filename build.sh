#!/bin/sh
# 公開するとき（Netlify のビルド）に、環境変数 MAPS_KEY の値を js/config.js に入れる。
# Google Maps の API キーを GitHub に置かずに、公開サイトにだけ入れるためのもの。
set -e
if [ -n "$MAPS_KEY" ]; then
  sed -i "s|export const MAPS_KEY = '';|export const MAPS_KEY = '$MAPS_KEY';|" js/config.js
  grep -q "MAPS_KEY = '$MAPS_KEY'" js/config.js && echo "MAPS_KEY を設定しました"
else
  echo "MAPS_KEY が未設定です（利用者が初回に API キーを入力する動作になります）"
fi
