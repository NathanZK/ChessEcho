package com.chessprobe.service.auth

/**
 * Already-validated external identity claims consumed at the provider-adapter
 * boundary. The upstream adapter is responsible for verifying the token/claims;
 * this value type carries only the provider-neutral fields the session core needs.
 *
 * @property issuer Identity provider; together with [subject] it uniquely identifies a user.
 * @property subject Provider's stable user id within [issuer].
 * @property emailSnapshot Email as last reported by the provider, or `null` if it sent none. Overwrites the
 *   stored snapshot on each sign-in.
 * @property emailVerified Whether the provider verified the email; `null` when unknown.
 */
data class VerifiedIdentityClaims(
    val issuer: String,
    val subject: String,
    val emailSnapshot: String? = null,
    val emailVerified: Boolean? = null,
)
