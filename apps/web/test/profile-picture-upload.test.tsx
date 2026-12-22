/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

jest.mock("next/image", () => ({
    __esModule: true,
    default: (props: { alt?: string }) => React.createElement("img", { alt: props.alt ?? "" }),
}));

jest.mock("@imagekit/next", () => ({
    upload: jest.fn(),
}), { virtual: true });

jest.mock("@/lib/utils/imagekit", () => ({
    getImageKitUploadAuth: jest.fn(),
}));

jest.mock("react-hot-toast", () => ({
    __esModule: true,
    default: { success: jest.fn(), error: jest.fn() },
}));

jest.mock("@/context/UserContext", () => ({
    useUser: () => ({
        user: { username: "ada", profilePicture: "" },
        refreshUser: jest.fn(),
    }),
}));

import { ProfilePictureUpload } from "@/components/home/ProfilePictureUpload";

describe("ProfilePictureUpload", () => {
    it("names the upload button and shows it on keyboard focus and touch screens", () => {
        render(<ProfilePictureUpload />);

        const button = screen.getByRole("button", { name: "Upload profile picture" });

        expect(button).toHaveClass("focus-visible:opacity-100", "[@media(hover:none)]:opacity-100");
        fireEvent.click(button);
        expect(screen.getByText("Update Profile Picture")).toBeInTheDocument();
    });
});
