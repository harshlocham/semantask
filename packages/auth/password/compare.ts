import bcrypt from "bcryptjs";

/**
 * Hash of a discarded random value, compared when there is no real one so that
 * the check takes as long. Must use `PASSWORD_HASH_ROUNDS`.
 */
export const PLACEHOLDER_PASSWORD_HASH =
    "$2b$10$MbHb3VuLfTuoGelEtOWKHeh5sRiARN4aHYuP40fKr5TDHgt4vjnx.";

export const comparePassword = async (
    password: string,
    hash: string
): Promise<boolean> => {
    return bcrypt.compare(password, hash);
};

/** Like `comparePassword`, but does the same work and fails when there is no hash. */
export const comparePasswordOrPlaceholder = async (
    password: string,
    hash: string | null | undefined
): Promise<boolean> => {
    const matches = await comparePassword(password, hash || PLACEHOLDER_PASSWORD_HASH);
    return Boolean(hash) && matches;
};
