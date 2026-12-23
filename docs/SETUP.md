# Setup guide (Hinglish)

VPS kabhi build nahi karta. GitHub Actions image aur APK banata hai, VPS sirf bani hui image utaarta hai.

1. [main branch banao](#1-main-branch)
2. [VPS par naya app purane ke bagal me chalao](#2-vps-par-chalao)
3. [Test karo, phir nginx badlo](#3-nginx-badlo)
4. [APK sign karo](#4-apk)
5. [Roz ke git commands](#5-roz-ke-git-commands)

## 1. main branch

`main` branch ban chuki hai, aur image sirf usi se publish hoti hai. Apne computer par code ek baar lao:

```bash
git clone -b main https://github.com/sec-learner/watch.git && cd watch
```

GitHub → Settings → General → Default branch me `main` chuno. Actions tab me "Web and server" green hone do.
Dobara build chahiye to Actions → Web and server → **Run workflow** → `main`.

Pehli baar image **private** banti hai. GitHub → aapki profile → Packages → `watch` → Package settings →
Change visibility → **Public** karo. (Isme koi secret nahi hota.) Private rakhna ho to VPS par `docker login ghcr.io` karna padega.

## 2. VPS par chalao

Naya app apne alag naam (`equzex-watch-app`), alag volume aur alag port (`127.0.0.1:8090`) par chalta hai.
Purana app aur baaki containers waise hi chalte rahenge.

```bash
mkdir -p ~/watch && cd ~/watch && curl -fsSO https://raw.githubusercontent.com/sec-learner/watch/main/docker-compose.yml && curl -fsS https://raw.githubusercontent.com/sec-learner/watch/main/.env.example -o .env && chmod 600 .env
```

Port khali hai ya nahi dekho. Kuch na dikhe to khali hai (warna `.env` me `WATCH_PORT=8091` likho):

```bash
sudo ss -ltnp | grep ':8090 '
```

`nano .env` se ye bharo:

| Setting | Kya likhna hai |
| --- | --- |
| `YOUTUBE_API_KEY` | purane `~/equzex-watch/env/production.toml` wali key |
| `TURN_URLS` | `turn:AAPKA_VPS_IP:3478?transport=udp,turn:AAPKA_VPS_IP:3478?transport=tcp` |
| `TURN_SECRET` | `~/equzex-watch/coturn/turnserver.conf` ka `static-auth-secret` |
| `UPLOAD_BASE_URL`, `MEDIA_BASE_URL` | `https://cdn.equzex.in` (step 3 ka cdn block lagane ke baad) |

Video badi disk par rakhne hon to pehli baar chalu karne se **pehle** `docker-compose.override.yml` banao (folder pehle se bana ho, malik `1000:1000`):

```yaml
volumes:
  data:
    driver: local
    driver_opts:
      type: none
      o: bind
      device: /mnt/BADI_DISK/equzex-watch
```

Chalu karo:

```bash
cd ~/watch && docker compose pull && docker compose up -d
```

```bash
curl -s http://127.0.0.1:8090/healthz
```

`ok` aana chahiye. Gadbad ho to `docker logs --tail 50 equzex-watch-app`.

## 3. nginx badlo

Site badalne se pehle apne computer se naya app dekh lo. Ye chalao, phir browser me `http://localhost:8090` kholo:

```bash
ssh -L 8090:127.0.0.1:8090 ubuntu@AAPKA_VPS_IP
```

Ab nginx ki file dhundo aur backup lo:

```bash
sudo grep -rl "equzex.in" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/
```

```bash
sudo cp -a /etc/nginx ~/nginx-backup-$(date +%F)
```

Domain ko port 8090 par bhejo. Server ki config is repo me jaan-boojh kar nahi rakhi jati. Zaroori baatein:

- WebSocket ke liye `Upgrade` aur `Connection` headers aage bhejo.
- `X-Forwarded-For` me visitor ka asli address do.
- Uploads aur videos ke raaste par `proxy_buffering` aur `proxy_request_buffering` band rakho.

```bash
sudo nginx -t && sudo systemctl reload nginx
```

`.env` badla ho to `cd ~/watch && docker compose up -d` dobara chalao.

**Wapas purana chahiye?** nginx ki backup file wapas rakho aur reload karo. Isliye purana app do-teen din band mat karna.
Sab theek lage to purana roko (delete nahi hota):

```bash
cd ~/equzex-watch && docker compose -f docker/docker-compose.equzex.yml stop
```

`equzex-coturn` ko mat rokna, calls usi se chalti hain. 

### Purane accounts, rooms aur videos laana

Nginx badalne se theek pehle ye karo. Purane database ko sirf **padha** jata hai, usme kuch badalta nahi.
Purane videos copy hote hain, isliye pehle dekho ki disk me utni jagah hai:

```bash
sudo du -sh /var/www/equzex-videos && df -h /
```

```bash
cd ~/watch && docker compose pull && docker compose up -d && docker compose stop && curl -fsSO https://raw.githubusercontent.com/sec-learner/watch/main/docs/export-old.sql
```

```bash
docker exec -i equzex-postgres psql -v ON_ERROR_STOP=1 -U equzex -d equzex -At < export-old.sql | docker compose run --rm -T -v /var/www/equzex-videos:/old:ro web node --disable-warning=ExperimentalWarning server/src/import.ts /old
```

```bash
docker compose start
```

Aakhri line batati hai kitne accounts, rooms aur videos aaye. Command dobara chalane se kuch double nahi hota.

- Log apne **purane password** se hi sign in karenge (naam ya email se).
- Permanent rooms, unke malik aur roles aate hain. Purane link `/room/naam` naye room par le jaate hain.
- Room permissions default ho jati hain, "private" room "unlisted" ban jata hai.
- Library me save kiye videos aate hain. Guest uploads (jo waise bhi 12 ghante me mit jate hain) nahi aate.
- Sirf Discord se bane accounts ko email se password reset karna hoga.
- Sab theek hone ke baad purane videos ka folder hata kar jagah khali kar sakte ho.

### Update

```bash
cd ~/watch && docker compose pull && docker compose up -d
```

Purane version par lautna ho to `.env` me `WATCH_TAG=` ke aage GitHub commit ka poora ID likho aur wahi command chalao.

### Backup

Isme accounts aur rooms aate hain, videos nahi (wo bahut badi ho sakti hain). App kuch second rukega:

```bash
cd ~/watch && docker compose stop && docker run --rm -v equzex-watch-app_data:/data:ro -v "$PWD":/out alpine tar czf /out/backup-$(date +%F).tgz --exclude ./media -C /data . ; docker compose start
```

## 4. APK

Har Android change par Actions ek APK banata hai: Actions → "Android app" → sabse naya run → Artifacts → `equzex-watch-apk`.
Signing key ke bina wo sirf testing ke liye hai: agla APK uske upar update nahi hoga.

**Apni key ek hi baar banao aur do jagah sambhal kar rakho.** Kho gayi to purane users ko update nahi de paoge.

```bash
keytool -genkeypair -v -keystore equzex.jks -alias equzex -keyalg RSA -keysize 4096 -validity 10000
```

```bash
base64 -w0 equzex.jks > equzex.b64
```

GitHub → repo → Settings → Secrets and variables → Actions → New repository secret:

- `ANDROID_KEYSTORE_B64`: `equzex.b64` ka poora text
- `ANDROID_KEYSTORE_PASSWORD`: key ka password

Dusron ko dene wala APK (Releases page par aata hai):

```bash
git tag v1.0.0 && git push origin v1.0.0
```

Room ke link seedhe app me khulein, iske liye key ka SHA-256 `.env` me `ANDROID_CERT_SHA256` me daalo:

```bash
keytool -list -v -keystore equzex.jks -alias equzex | grep SHA256:
```

App apne aap `https://watch.equzex.in` se judta hai, isliye **pehle server badlo, phir APK baanto**.
Test ke liye app ke Account screen me doosra server address likh sakte ho.

## 5. Roz ke git commands

Kaam shuru karne se pehle naya code lao:

```bash
git pull
```

Apna kaam GitHub par bhejo:

```bash
git add -A && git commit -m "kya badla" && git push
```

`.env`, `*.jks` aur `*.apk` git me jaate hi nahi: `.gitignore` unhe rokta hai (`*.b64` bhi).
