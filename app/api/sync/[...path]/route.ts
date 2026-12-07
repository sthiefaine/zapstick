import {handleCollectionSync} from '@/lib/server/collection-sync';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const revalidate=0;
export const GET=handleCollectionSync;
export const POST=handleCollectionSync;
export const PUT=handleCollectionSync;
export const DELETE=handleCollectionSync;
