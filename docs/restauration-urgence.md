# Restauration d'urgence d'une sauvegarde Kalico

Cette procédure restaure une archive créée par `scripts/backup.sh`. Elle a été validée avec un dump produit par `pg_dump 16.14`, un serveur PostgreSQL 16.4 et un client `psql 16.16` fourni par `postgres:16-alpine`.

## Pourquoi le client de restauration est imposé

Les versions corrigées de `pg_dump` ajoutent les commandes `\restrict` et `\unrestrict` aux dumps texte. Un client `psql 16.4` ne les reconnaît pas et refuse le dump avant de créer les objets. Pour un dump PostgreSQL 16 récent, utiliser `psql 16.10` ou plus récent. Le serveur cible peut rester sur une version 16.x plus ancienne pendant une restauration d'urgence, car c'est le client qui interprète le fichier.

Le dump d'une base ne contient pas les rôles globaux. Le rôle `pgbouncer_auth` doit donc être créé avant `psql -f`. Ne pas exécuter le fichier complet `init-pgbouncer-auth.sql` avant la restauration : le dump contient déjà le schéma et la fonction `pgbouncer`, ce qui provoquerait des conflits de création.

## Règles de sécurité

1. Ne jamais restaurer directement dans le volume de production avant une validation sur un volume jetable.
2. Ne jamais afficher la clé age, `DB_PASSWORD` ou `PGBOUNCER_AUTH_PASSWORD`.
3. Ne jamais transmettre l'archive par HTTP. Elle reste chiffrée jusqu'au poste de restauration.
4. Conserver l'ancien volume PostgreSQL jusqu'à validation fonctionnelle et accord explicite de bascule.
5. Lancer les commandes sensibles dans un sous-shell afin qu'un échec ne ferme pas la session root interactive.

## 1. Vérifier et extraire l'archive

Les variables suivantes sont des exemples de chemins locaux. La clé age est apportée manuellement depuis le gestionnaire de mots de passe.

```bash
bash -Eeuo pipefail <<'EOF'
RESTORE_ROOT=/srv/kalico-restore
ARCHIVE=/srv/kalico-restore/kalico_YYYYMMDD_HHMMSS.tar.gz.age
CHECKSUM=${ARCHIVE}.sha256
IDENTITY=/srv/kalico-restore/age-identity.txt

install -d -m 700 "$RESTORE_ROOT/extracted"
cd "$RESTORE_ROOT"
sha256sum -c "$CHECKSUM"
age --decrypt --identity "$IDENTITY" --output backup.tar.gz "$ARCHIVE"
tar -C extracted -xzf backup.tar.gz
test -s extracted/postgres.sql
test -s extracted/.env.production.local
grep -m1 '^-- Dumped from database version ' extracted/postgres.sql
grep -m1 '^\\restrict ' extracted/postgres.sql
EOF
```

Arrêter la procédure si le checksum, le déchiffrement ou l'une des deux vérifications du dump échoue.

## 2. Vérifier le client `psql`

```bash
bash -Eeuo pipefail <<'EOF'
CLIENT_IMAGE=postgres:16-alpine
docker pull "$CLIENT_IMAGE"
CLIENT_VERSION=$(docker run --rm "$CLIENT_IMAGE" psql --version | awk '{print $3}')
printf 'Client de restauration: %s\n' "$CLIENT_VERSION"
test "$(printf '%s\n%s\n' 16.10 "$CLIENT_VERSION" | sort -V | head -n1)" = 16.10
EOF
```

Le test doit afficher une version égale ou supérieure à `16.10`. Au 29 novembre 2026, `postgres:16-alpine` fournit `psql 16.16`.

## 3. Démarrer un serveur cible jetable

Le serveur peut utiliser l'image 16.x actuellement déployée. Le conteneur temporaire ne monte pas `docker/postgres/init-pgbouncer-auth.sql`.

```bash
bash -Eeuo pipefail <<'EOF'
RESTORE_ROOT=/srv/kalico-restore
SERVER_IMAGE=$(awk -F= '$1 == "POSTGRES_IMAGE" {sub(/^[^=]*=/, ""); print; exit}' "$RESTORE_ROOT/extracted/.env.production.local")
DB_USER=$(awk -F= '$1 == "DB_USER" {sub(/^[^=]*=/, ""); print; exit}' "$RESTORE_ROOT/extracted/.env.production.local")
DB_NAME=$(awk -F= '$1 == "DB_NAME" {sub(/^[^=]*=/, ""); print; exit}' "$RESTORE_ROOT/extracted/.env.production.local")
test -n "$SERVER_IMAGE"
test -n "$DB_USER"
test -n "$DB_NAME"

read -rsp 'Mot de passe local jetable PostgreSQL: ' RESTORE_DB_PASSWORD
printf '\n'
docker volume create kalico_postgres_restore_test >/dev/null
docker run -d \
  --name kalico-postgres-restore-test \
  -e "POSTGRES_USER=$DB_USER" \
  -e "POSTGRES_PASSWORD=$RESTORE_DB_PASSWORD" \
  -e "POSTGRES_DB=$DB_NAME" \
  -v kalico_postgres_restore_test:/var/lib/postgresql/data \
  "$SERVER_IMAGE" >/dev/null

ready=false
for attempt in $(seq 1 60); do
  if docker exec kalico-postgres-restore-test pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
    sleep 4
    if docker exec kalico-postgres-restore-test pg_isready -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
      ready=true
      break
    fi
  fi
  sleep 2
done
[[ $ready == true ]]
EOF
```

## 4. Créer uniquement le rôle global manquant

```bash
bash -Eeuo pipefail <<'EOF'
read -rsp 'Mot de passe du rôle pgbouncer_auth: ' PGBOUNCER_AUTH_PASSWORD
printf '\n'
docker exec \
  -e "PGBOUNCER_AUTH_PASSWORD=$PGBOUNCER_AUTH_PASSWORD" \
  kalico-postgres-restore-test sh -ec '
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'"'"'SQL'"'"'
\getenv pgbouncer_auth_password PGBOUNCER_AUTH_PASSWORD
CREATE ROLE pgbouncer_auth WITH LOGIN PASSWORD :'pgbouncer_auth_password';
SQL
  '
unset PGBOUNCER_AUTH_PASSWORD
EOF
```

Résultat attendu : `CREATE ROLE`. Toute erreur arrête la restauration.

## 5. Restaurer avec le client récent

Le dossier extrait est monté en lecture seule dans le client. Aucun pipe PowerShell ni réencodage du dump n'intervient.

```bash
bash -Eeuo pipefail <<'EOF'
RESTORE_ROOT=/srv/kalico-restore
CLIENT_IMAGE=postgres:16-alpine
DB_USER=$(awk -F= '$1 == "DB_USER" {sub(/^[^=]*=/, ""); print; exit}' "$RESTORE_ROOT/extracted/.env.production.local")
DB_NAME=$(awk -F= '$1 == "DB_NAME" {sub(/^[^=]*=/, ""); print; exit}' "$RESTORE_ROOT/extracted/.env.production.local")
read -rsp 'Mot de passe local jetable PostgreSQL: ' RESTORE_DB_PASSWORD
printf '\n'

docker run --rm \
  --network container:kalico-postgres-restore-test \
  -e "PGPASSWORD=$RESTORE_DB_PASSWORD" \
  -v "$RESTORE_ROOT/extracted:/restore:ro" \
  "$CLIENT_IMAGE" \
  psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" -f /restore/postgres.sql
unset RESTORE_DB_PASSWORD
EOF
```

Résultat attendu : code de sortie nul. Un message `invalid command \\restrict` prouve que le client choisi est trop ancien.

## 6. Vérifications obligatoires

```bash
bash -Eeuo pipefail <<'EOF'
docker exec kalico-postgres-restore-test sh -ec '
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At <<'"'"'SQL'"'"'
SELECT current_database();
SELECT current_setting('"'"'server_version'"'"');
SELECT '"'"'users'"'"', count(*) FROM users;
SELECT '"'"'refresh_tokens'"'"', count(*) FROM refresh_tokens;
SELECT '"'"'auth_sessions'"'"', count(*) FROM auth_sessions;
SELECT rolname FROM pg_roles WHERE rolname = '"'"'pgbouncer_auth'"'"';
SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '"'"'pgbouncer'"'"' AND p.proname = '"'"'user_lookup'"'"';
SELECT md5(string_agg(name, '"'"'|'"'"' ORDER BY id)) FROM categories;
SQL
'
EOF
```

Comparer les trois comptages et le MD5 des catégories aux valeurs relevées juste avant la sauvegarde. Vérifier ensuite les migrations, un login, une lecture publique et une opération authentifiée sur cette copie uniquement.

## 7. Nettoyage de la validation locale

```bash
bash -Eeuo pipefail <<'EOF'
docker rm -f kalico-postgres-restore-test >/dev/null 2>&1 || true
docker volume rm kalico_postgres_restore_test >/dev/null 2>&1 || true
rm -f -- /srv/kalico-restore/age-identity.txt /srv/kalico-restore/backup.tar.gz
rm -rf -- /srv/kalico-restore/extracted
EOF
```

Vérifier qu'aucune clé, aucun dump et aucun fichier `.env.production.local` déchiffré ne subsiste.

## 8. Promotion vers la production

La promotion exige une fenêtre distincte et un accord explicite. Elle doit suivre cet ordre :

1. Nouvelle sauvegarde chiffrée et checksum.
2. Arrêt des écritures applicatives.
3. Copie physique à froid du volume actuel vers un volume de retour arrière.
4. Restauration logique validée dans un nouveau volume, sans monter le script d'initialisation.
5. Création préalable du seul rôle `pgbouncer_auth`.
6. Bascule contrôlée de PostgreSQL et PgBouncer vers le volume restauré.
7. Comparaison des comptages, test d'authentification, santé API et suite de vérification.
8. Conservation de l'ancien volume jusqu'à la fin de la période d'observation.

Ne jamais supprimer ou réutiliser le volume de production dans la même commande que la restauration. La procédure de bascule doit nommer explicitement les deux volumes et fournir une commande de retour arrière avant toute action destructive.

## Validation connue

Le scénario suivant a été exécuté localement le 29 novembre 2026 :

- dump texte produit par `pg_dump 16.14`, contenant `\restrict` ;
- échec attendu avec `psql 16.4` sur `invalid command \\restrict` ;
- création préalable de `pgbouncer_auth` ;
- restauration réussie avec `psql 16.16` ;
- serveur cible PostgreSQL 16.x, deux lignes accentuées et MD5 vérifiés ;
- rôle `pgbouncer_auth` présent après restauration.
