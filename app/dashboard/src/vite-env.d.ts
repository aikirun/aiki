/// <reference types="vite/client" />

interface ImportMetaEnv {
	readonly VITE_AIKI_SERVER_URL?: string;
}

interface Window {
	readonly __AIKI_SERVER_URL__?: string;
}
