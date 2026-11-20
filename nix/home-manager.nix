# One symlink per pstack skill in each CLI's skill folder, so a skill the operator already owns can be left out by name.
self:
{ config, lib, pkgs, ... }:
let
  cfg = config.programs.pstack-hc;
  folders = { claude = ".claude/skills"; agents = ".agents/skills"; codex = ".codex/skills"; agy = ".gemini/config/skills"; };
  names = lib.subtractLists cfg.excludeSkills self.skillNames;
  links = folder: lib.listToAttrs (map (n: {
    name = "${folder}/${n}";
    value.source = "${cfg.package}/share/pstack-hc/pstack/skills/${n}";
  }) names);
in {
  options.programs.pstack-hc = {
    enable = lib.mkEnableOption "pstack-hc and its skill links";
    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      description = "The pstack-hc package. Links point into its generated tree.";
    };
    # pstack's copies stay in the tree and every pstack skill reaches them by absolute path, so excluding one renames nothing.
    excludeSkills = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "Skill names the operator already uses; these are not linked.";
    };
    folders = lib.mapAttrs (cli: dir: lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Link the skills into ~/${dir}.";
    }) folders;
  };

  config = lib.mkIf cfg.enable {
    home.packages = [ cfg.package ];
    home.file = lib.mkMerge (lib.mapAttrsToList (cli: dir: lib.mkIf cfg.folders.${cli} (links dir)) folders);
  };
}
