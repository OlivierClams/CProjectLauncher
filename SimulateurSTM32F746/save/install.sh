#!/bin/bash
# Installation du simulateur STM32F746G-DISCO sur le Raspberry Pi. À lancer depuis ce dossier : sudo ./install.sh
# Relancer le même script installe une nouvelle version (les fichiers de /opt/simstm32 sont remplacés).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Lance avec sudo : sudo ./install.sh"; exit 1; }
command -v node >/dev/null || { echo "Node.js introuvable."; exit 1; }
NODE_MAJ=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJ" -ge 18 ] || { echo "Node.js 18 ou plus requis (trouvé : $(node -v))."; exit 1; }
if ss -ltn 2>/dev/null | grep -q '127.0.0.1:3101 ' && ! systemctl is-active --quiet simstm32; then
  echo "Le port 3101 est déjà utilisé par un autre programme : change PORT dans simstm32.service et simstm32-apache.conf."; exit 1
fi

echo "== Utilisateur système et dossier"
id simstm32 >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin simstm32
rm -rf /opt/simstm32 && mkdir -p /opt/simstm32
cp -r server.js page /opt/simstm32/
chown -R root:root /opt/simstm32 && chmod -R a+rX,go-w /opt/simstm32

echo "== Service systemd"
cp simstm32.service /etc/systemd/system/simstm32.service
systemctl daemon-reload
systemctl enable --now simstm32
systemctl restart simstm32

echo "== Apache (proxy vers Node)"
a2enmod proxy proxy_http headers >/dev/null
cp simstm32-apache.conf /etc/apache2/conf-available/simstm32.conf
a2enconf simstm32 >/dev/null
apache2ctl configtest && systemctl reload apache2

sleep 1
echo "== Vérification"
curl -fsS http://127.0.0.1:3101/ >/dev/null && echo "   Node répond sur 127.0.0.1:3101" || echo "   ÉCHEC : voir journalctl -u simstm32 -n 30"
curl -fsS -o /dev/null http://127.0.0.1:3101/examples.json && echo "   exemples de firmware disponibles" || true
echo
echo "Simulateur : https://<ton-adresse>/simstm32/"
