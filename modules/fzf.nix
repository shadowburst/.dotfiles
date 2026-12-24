_: {
  flake.homeModules.cli =
    { ... }:
    {
      programs.fzf = {
        enable = true;
        historyWidget.command = ""; # Atuin owns Ctrl+R.
        defaultOptions = [
          "--prompt=' '"
          "--pointer=''"
          "--header=''"
          "--border=rounded"
          "--preview-window=border-left"
          "--layout=reverse"
          "--highlight-line"
        ];
      };
    };
}
