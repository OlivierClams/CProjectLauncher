# Simulateur STM32F746G-DISCO — serveur Node.js

**Version : v3.12.0** (CalVer 2026.12.26)

## Ce que fait l'application
- **Page unique** `https://<adresse>/simstm32/` : le simulateur de la carte STM32F746G-DISCO
  (écran tactile, LED, boutons, potentiomètre, moniteur série, traceur, capteurs du TP drone, Ethernet).
- **Ethernet** : le réseau est virtuel et reste dans le navigateur (sockets UDP/TCP entre le firmware et un PC simulé).
  Le serveur n'ouvre aucun socket pour les étudiants : son isolement réseau est inchangé.
- **Tout le calcul se fait dans le navigateur** de chaque étudiant : le Pi ne fait que distribuer
  environ 1 Mo de fichiers, une fois par visite. La charge reste négligeable même avec une classe entière.
- **Aucune donnée n'est enregistrée sur le Pi** : les firmwares que les étudiants ouvrent restent
  dans leur navigateur et ne sont jamais envoyés au serveur. Le serveur n'accepte que GET et HEAD.
- Les firmwares d'exemple sont dans `page/examples.json`.

## Installation (une fois)
```bash
# copier le dossier sur le Pi, par exemple dans ~/simstm32, puis :
cd ~/simstm32
sudo ./install.sh
```
Le script :
- crée un utilisateur système `simstm32` sans droits ;
- copie l'application dans `/opt/simstm32` (lecture seule) ;
- isole le service du réseau : il ne peut parler qu'à Apache, sur la machine elle-même, et n'écrit nulle part ;
- installe et démarre le service `simstm32` (Node écoute **uniquement sur 127.0.0.1:3101**) ;
- active dans Apache les modules `proxy`, `proxy_http` et `headers`, plus le fichier `simstm32.conf`,
  qui publie l'application sous `/simstm32/`.

`haras-ssl.conf` n'est pas modifié. La page est donc servie en HTTPS par le site haras :
- en local : `https://<IP-du-Pi>:8444/simstm32/`
- depuis l'extérieur : `https://totoro-emby.duckdns.org:10444/simstm32/`

Aucun port supplémentaire n'est à ouvrir sur la Freebox.

## Mise à jour
Remplacer le contenu de `page/` (nouvelle version du simulateur, nouveaux exemples), puis :
```bash
cd ~/simstm32 && sudo ./install.sh
```
Les navigateurs revalident les fichiers à chaque visite : la nouvelle version est vue tout de suite.

## Commandes utiles
```bash
systemctl status simstm32 --no-pager    # état du service
journalctl -u simstm32 -n 30            # erreurs éventuelles
curl -I http://127.0.0.1:3101/          # le serveur répond-il ?
```
- Ne plus rien exposer (fin du TP) :
  `sudo systemctl stop simstm32 && sudo a2disconf simstm32 && sudo systemctl reload apache2`
- Remettre en ligne :
  `sudo a2enconf simstm32 && sudo systemctl start simstm32 && sudo systemctl reload apache2`

## Désinstallation
```bash
sudo systemctl disable --now simstm32 && sudo a2disconf simstm32 && sudo systemctl reload apache2
sudo rm -rf /opt/simstm32 /etc/systemd/system/simstm32.service /etc/apache2/conf-available/simstm32.conf
sudo userdel simstm32
```
