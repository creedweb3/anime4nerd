// Anime4Nerd anti-ringing, part 2 of 2: keeps the upscaled picture from going darker than the
// darkest source pixel nearby (minus a little slack), which removes the dark halos sharpening
// leaves beside edges. Lines keep their sharpness: values inside the local range are untouched.
// Runs after the Anime4K networks and before Darken/Thin, so the line effects still apply.
// The bright side is Anime4K_Clamp_Highlights' job. MIT License, Anime4Nerd.

//!DESC A4N-Antiring-Clamp-Dark
//!HOOK MAIN
//!BIND HOOKED
//!BIND STATSMIN
//!BIND STATSMAX

// Overshoot allowed below the local minimum, as a fraction of the local range (max - min).
#define SLACK 0.0

float get_luma(vec4 rgba) {
	return dot(vec4(0.299, 0.587, 0.114, 0.0), rgba);
}

vec4 hook() {
	vec4 c = HOOKED_tex(HOOKED_pos);
	float y = get_luma(c);
	float lo = STATSMIN_tex(HOOKED_pos).x;
	float hi = STATSMAX_tex(HOOKED_pos).x;
	float floorY = lo - SLACK * max(hi - lo, 0.0);
	// As in Clamp_Highlights: with BT.709's Y->RGB rows all 1, shifting RGB equally shifts luma.
	return c + max(floorY - y, 0.0);
}
