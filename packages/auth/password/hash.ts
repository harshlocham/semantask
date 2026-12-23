import bcrypt from "bcryptjs";

export const PASSWORD_HASH_ROUNDS = 10;

export const hashPassword = async (password: string): Promise<string> => {
    return bcrypt.hash(password, PASSWORD_HASH_ROUNDS);
};
