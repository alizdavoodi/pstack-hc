{
  description = "pstack-hc: upstream pstack with every subagent as an hc terminal";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  # The pin is flake.lock. A candidate revision builds with --override-input upstream github:cursor/plugins/<sha> without moving it.
  inputs.upstream = { url = "github:cursor/plugins"; flake = false; };

  outputs = { self, nixpkgs, upstream }:
    let
      lib = nixpkgs.lib;
      systems = [ "aarch64-darwin" "x86_64-darwin" "x86_64-linux" "aarch64-linux" ];
      each = f: lib.genAttrs systems (s: f nixpkgs.legacyPackages.${s});
      source = files: lib.fileset.toSource { root = ./.; fileset = lib.fileset.unions files; };
      app = source [ ./generate.mjs ./port ./src ];
      companions = map (c: c.skill) (builtins.fromJSON (builtins.readFile ./port/companions.json));
      # The unit tier guards the docs and the fixtures too, so it gets the whole checkout; a hand-kept list of what a
      # check may read lags the doc that names a new file, which is the drift these tests exist to catch.
      tests = source [ ./. ];
    in {
      # Read at eval time from the fetched source, so the home-manager module can list one link per skill without a build.
      # Companions are skills generate.mjs bundles from sibling upstream plugins, listed in port/companions.json.
      skillNames = builtins.attrNames (builtins.readDir "${upstream}/pstack/skills") ++ companions;
      upstreamRev = upstream.rev;

      packages = each (pkgs: {
        # One derivation: the generator embeds its output path in links, so it must write the tree at its final place.
        default = pkgs.runCommand "pstack-hc" { nativeBuildInputs = [ pkgs.nodejs pkgs.makeWrapper ]; } ''
          share=$out/share/pstack-hc
          mkdir -p $share
          cp -r ${app}/src ${app}/port $share/
          node ${app}/generate.mjs ${upstream} $share/pstack
          makeWrapper ${pkgs.bun}/bin/bun $out/bin/pstack-hc --set PSTACK_HC_TREE $share --set PSTACK_HC_BIN $out/bin/pstack-hc --add-flags $share/src/main.ts
        '';
      });

      apps = lib.genAttrs systems (s: {
        default = { type = "app"; program = "${self.packages.${s}.default}/bin/pstack-hc"; };
      });

      # Unit tier only: the hermetic tier needs a live hc core, which a build sandbox does not have.
      checks = each (pkgs: {
        # git, rg and the pinned upstream let test/unit/audit.test.ts run the worktree audit as the build patches it.
        unit = pkgs.runCommand "pstack-hc-unit" { nativeBuildInputs = [ pkgs.bun pkgs.nodejs pkgs.git pkgs.ripgrep ]; } ''
          cp -r ${tests} src && chmod -R u+w src && cd src
          HOME=$TMPDIR XDG_CONFIG_HOME=$TMPDIR/config PSTACK_HC_UPSTREAM=${upstream} bun test test/unit
          touch $out
        '';
      });

      homeManagerModules.default = import ./nix/home-manager.nix self;
    };
}
