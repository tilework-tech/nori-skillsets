import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import {
  initializeAuth,
  inMemoryPersistence,
  signInWithEmailAndPassword,
  signInWithCredential,
  signOut,
  GoogleAuthProvider,
  type Auth,
} from "firebase/auth";

import type { FirebaseConfig } from "./auth.js";

let cachedApp: FirebaseApp | undefined;
let cachedAuth: Auth | undefined;

export const initFirebase = (config: FirebaseConfig): Auth => {
  if (cachedAuth) return cachedAuth;
  cachedApp = initializeApp(config);
  cachedAuth = initializeAuth(cachedApp, { persistence: inMemoryPersistence });
  return cachedAuth;
};

export const firebaseEmailLogin = async (
  config: FirebaseConfig,
  email: string,
  password: string,
): Promise<string> => {
  const auth = initFirebase(config);
  const credential = await signInWithEmailAndPassword(auth, email, password);
  return credential.user.getIdToken();
};

export const clearFirebase = async (): Promise<void> => {
  if (cachedAuth) {
    await signOut(cachedAuth);
  }
  if (cachedApp) {
    await deleteApp(cachedApp);
  }
  cachedApp = undefined;
  cachedAuth = undefined;
};

export const firebaseGoogleLogin = async (
  config: FirebaseConfig,
  googleIdToken: string,
): Promise<string> => {
  const auth = initFirebase(config);
  const oauthCredential = GoogleAuthProvider.credential(googleIdToken);
  const credential = await signInWithCredential(auth, oauthCredential);
  return credential.user.getIdToken();
};
