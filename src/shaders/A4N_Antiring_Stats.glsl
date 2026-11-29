// Anime4Nerd anti-ringing, part 1 of 2: the darkest luma in a 5x5 window of the source frame.
// The dark-side counterpart of Anime4K_Clamp_Highlights' STATSMAX (same window, same luma).
// MIT License, Anime4Nerd.

//!DESC A4N-Antiring-Statistics-Min-H
//!HOOK MAIN
//!BIND HOOKED
//!SAVE STATSMIN
//!COMPONENTS 1

float get_luma(vec4 rgba) {
	return dot(vec4(0.299, 0.587, 0.114, 0.0), rgba);
}

vec4 hook() {
	float gmin = 1e9;
	for (int i = 0; i < 5; i++) {
		gmin = min(gmin, get_luma(MAIN_texOff(vec2(i - 2, 0))));
	}
	return vec4(gmin, 0.0, 0.0, 0.0);
}

//!DESC A4N-Antiring-Statistics-Min-V
//!HOOK MAIN
//!BIND HOOKED
//!BIND STATSMIN
//!SAVE STATSMIN
//!COMPONENTS 1

vec4 hook() {
	float gmin = 1e9;
	for (int i = 0; i < 5; i++) {
		gmin = min(gmin, STATSMIN_texOff(vec2(0, i - 2)).x);
	}
	return vec4(gmin, 0.0, 0.0, 0.0);
}
