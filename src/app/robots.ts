import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/google88e825ba461d2bb7.html"],
      disallow: ["/dashboard", "/api/"],
    },
  };
}
