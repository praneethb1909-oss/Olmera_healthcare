import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

interface ViteFirebaseEnv {
  VITE_FIREBASE_API_KEY?: string;
  VITE_FIREBASE_AUTH_DOMAIN?: string;
  VITE_FIREBASE_PROJECT_ID?: string;
  VITE_FIREBASE_STORAGE_BUCKET?: string;
  VITE_FIREBASE_MESSAGING_SENDER_ID?: string;
  VITE_FIREBASE_APP_ID?: string;
  VITE_FIREBASE_MEASUREMENT_ID?: string;
}

const viteEnv = (import.meta as unknown as { env?: ViteFirebaseEnv }).env;
const procEnv = typeof process !== 'undefined' ? process.env : undefined;

const rawApiKey = viteEnv?.VITE_FIREBASE_API_KEY ?? procEnv?.VITE_FIREBASE_API_KEY;
export const isFirebaseConfigured = Boolean(
  rawApiKey && 
  rawApiKey !== 'your_firebase_api_key_here' &&
  !rawApiKey.includes('Demo') &&
  !rawApiKey.includes('demo') &&
  !rawApiKey.includes('placeholder') &&
  !rawApiKey.includes('dummy')
);

const firebaseConfig = {
  apiKey: rawApiKey || 'demo_local_testing_firebase_key',
  authDomain: (viteEnv?.VITE_FIREBASE_AUTH_DOMAIN ?? procEnv?.VITE_FIREBASE_AUTH_DOMAIN) || 'olmera-app.firebaseapp.com',
  projectId: (viteEnv?.VITE_FIREBASE_PROJECT_ID ?? procEnv?.VITE_FIREBASE_PROJECT_ID) || 'olmera-app',
  storageBucket: (viteEnv?.VITE_FIREBASE_STORAGE_BUCKET ?? procEnv?.VITE_FIREBASE_STORAGE_BUCKET) || 'olmera-app.appspot.com',
  messagingSenderId: (viteEnv?.VITE_FIREBASE_MESSAGING_SENDER_ID ?? procEnv?.VITE_FIREBASE_MESSAGING_SENDER_ID) || '123456789012',
  appId: (viteEnv?.VITE_FIREBASE_APP_ID ?? procEnv?.VITE_FIREBASE_APP_ID) || '1:123456789012:web:abcdef1234567890abcdef',
  measurementId: (viteEnv?.VITE_FIREBASE_MEASUREMENT_ID ?? procEnv?.VITE_FIREBASE_MEASUREMENT_ID) || 'G-XXXXXXXXXX'
};

if (!isFirebaseConfigured) {
  console.warn('Firebase configuration is using demo/placeholder values. Real authentication and database operations require active Firebase keys in .env.');
}

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);
