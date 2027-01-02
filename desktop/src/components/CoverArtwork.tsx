import React, { useState } from "react";

interface CoverArtworkProps {
  coverUrl: string;
  alt: string;
  isPlaying: boolean;
  size: "sm" | "lg";
  className?: string;
}

export const CoverArtwork: React.FC<CoverArtworkProps> = React.memo(
  ({ coverUrl, alt, isPlaying, size, className = "" }) => {
    const [failedUrl, setFailedUrl] = useState<string>("");
    const showImage = Boolean(coverUrl) && failedUrl !== coverUrl;

    if (showImage) {
      return (
        <img
          src={coverUrl}
          alt={alt}
          decoding="async"
          onError={() => setFailedUrl(coverUrl)}
          className={`block h-full w-full object-cover select-none ${className}`}
        />
      );
    }

    if (size === "lg") {
      return (
        <div
          className={`flex h-full w-full items-center justify-center bg-gradient-to-br from-[#27272A] via-[#18181B] to-[#09090B] ${className}`}
        >
          <div
            className="vinyl-spin relative flex h-[74%] w-[74%] items-center justify-center rounded-full border border-white/10 bg-[radial-gradient(circle_at_center,#27272A_0%,#111113_46%,#1E1E22_48%,#111113_64%,#1E1E22_66%,#09090B_100%)] shadow-[0_18px_45px_rgba(0,0,0,0.55)]"
            style={{ animationPlayState: isPlaying ? "running" : "paused" }}
          >
            <div className="flex h-[34%] w-[34%] items-center justify-center rounded-full border-4 border-[#09090B] bg-gradient-to-br from-[#F43F5E] to-[#BE123C] shadow-inner">
              <div className="h-3.5 w-3.5 rounded-full bg-[#18181B]" />
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        className={`flex h-full w-full items-center justify-center bg-[#F4F4F5] ${className}`}
      >
        <div
          className="vinyl-spin flex h-9 w-9 items-center justify-center rounded-full border border-[#27272A] bg-[#18181B] shadow-xs"
          style={{ animationPlayState: isPlaying ? "running" : "paused" }}
        >
          <div className="h-3 w-3 rounded-full bg-[#E11D48]" />
        </div>
      </div>
    );
  }
);

CoverArtwork.displayName = "CoverArtwork";
