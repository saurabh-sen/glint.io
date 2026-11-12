# Cloud Run (apps/web)

Landing page + `/admin` deploy as one Next.js service in `asia-south1`.

```sh
docker build -f apps/web/Dockerfile -t asia-south1-docker.pkg.dev/<project>/glint/web:<sha> .
docker push asia-south1-docker.pkg.dev/<project>/glint/web:<sha>
gcloud run deploy glint-web --image asia-south1-docker.pkg.dev/<project>/glint/web:<sha> \
  --region asia-south1 --min-instances 0 --max-instances 2 --allow-unauthenticated
```
