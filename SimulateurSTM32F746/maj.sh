#!/bin/bash

scp olivier@192.168.27.65:~/Nextcloud/Sources/Mac/app.js ./page
scp olivier@192.168.27.65:~/Nextcloud/Sources/Mac/index.html ./page
sudo ./install.sh
