import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { ClientLayout } from "@/components/ClientLayout";

// P2-8 (auditoria): fontes SELF-HOSTED. Antes era next/font/google — o
// build de producao dependia de rede externa pro Google Fonts e quebrava
// em ambiente sem acesso (aconteceu na medicao da auditoria). Os woff2
// (fontes variaveis, subset latin) vivem em src/assets/fonts.
const inter = localFont({
  src: "../assets/fonts/inter-latin.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

const outfit = localFont({
  src: "../assets/fonts/outfit-latin.woff2",
  variable: "--font-outfit",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: "WhatSaas - WhatsApp Marketing Platform",
  description: "Plataforma SaaS para automação de WhatsApp Marketing com IA",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" className={`${inter.variable} ${outfit.variable}`} suppressHydrationWarning>
      <body className={inter.className} suppressHydrationWarning>
        <ClientLayout>{children}</ClientLayout>
      </body>
    </html>
  );
}
